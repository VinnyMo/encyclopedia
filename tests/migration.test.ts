import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

test("upgrade a v1 library with an existing volume, saved job and paid call", () => {
  const dir = mkdtempSync(join(tmpdir(), "encyclopedia-migration-"));
  const openApp = () =>
    execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--input-type=module",
        "-e",
        "import {db} from './server/db.ts';db.close()",
      ],
      { env: { ...process.env, DATA_DIR: dir } },
    );
  try {
    openApp();
    const file = join(dir, "library.sqlite");
    const legacy = new DatabaseSync(file);
    legacy.exec(`DROP INDEX calls_job;
      ALTER TABLE jobs DROP COLUMN required_usd;
      ALTER TABLE jobs DROP COLUMN allowance;
      ALTER TABLE articles DROP COLUMN allowance;
      PRAGMA user_version=1;
      INSERT INTO articles(id,title,canonical,category,created) VALUES(1,'Solar System','solar system','Astronomy','2026-01-01');
      INSERT INTO jobs(kind,query,term,article_id,stage,status,state,created,updated) VALUES('article','Solar System','solar system',1,'Editing','failed','{"review":{"issues":["fixture issue"]}}','2026-01-01','2026-01-01');
      INSERT INTO calls(job_id,stage,created,status,reserved,cost) VALUES(1,'Reviewing','2026-01-01','settled',0.25,0.2);`);
    legacy.close();
    openApp();
    openApp();
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, 2);
      assert.equal(
        db.prepare("SELECT allowance FROM articles").get()?.allowance,
        3,
      );
      const job = db.prepare("SELECT * FROM jobs").get()!;
      assert.equal(job.stage, "Editing");
      assert.equal(job.status, "failed");
      assert.deepEqual(JSON.parse(String(job.state)).review.issues, [
        "fixture issue",
      ]);
      assert.equal(
        db.prepare("SELECT sum(cost) AS usd FROM calls").get()?.usd,
        0.2,
      );
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
