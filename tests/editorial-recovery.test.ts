import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture } from "./fixture.ts";
import type { Provider } from "../server/queue.ts";
test("recover an older settled rejection, edit using its feedback, and hold with actionable findings at the limit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "encyclopedia-edits-"));
  process.env.DATA_DIR = dir;
  const { db, search, run, one, retryJob } = await import("../server/db.ts");
  const { tick } = await import("../server/queue.ts");
  try {
    const id = search("Solar System").jobId!;
    const current = () => one("SELECT * FROM jobs WHERE id=?", id)!;
    for (let i = 0; i < 5; i++) await tick(fixture);
    assert.equal(current().stage, "Reviewing");
    run(
      "INSERT INTO calls(job_id,stage,created,status,reserved,response_id,cost) VALUES(?,'Reviewing',datetime('now'),'settled',0.02,'resp_prior',0.003)",
      id,
    );
    run(
      "UPDATE jobs SET status='failed',error='Revision still requires editorial corrections' WHERE id=?",
      id,
    );
    retryJob(current());
    const count = () =>
      one("SELECT count(*) n FROM calls WHERE job_id=?", id)!.n;
    const before = count();
    let finding = "Specific correction from the second review";
    const reviewer: Provider = {
      ...fixture,
      async perform(stage, input, hooks) {
        if (stage === "Reviewing") {
          assert.equal(
            hooks.responseId,
            count() === before ? "resp_prior" : undefined,
          );
          return {
            data: { approved: false, issues: [finding] },
            usage: { cost: 0.003 },
          };
        }
        if (stage === "Editing")
          assert.deepEqual(input.review.issues, [finding]);
        return fixture.perform(stage, input, hooks);
      },
    };
    await tick(reviewer);
    assert.equal(count(), before);
    assert.equal(current().stage, "Editing");
    await tick(reviewer);
    finding = "Outstanding issue after the second edit";
    await tick(reviewer);
    assert.equal(current().status, "failed");
    assert.equal(current().stage, "Editing");
    assert.deepEqual(JSON.parse(current().state).review.issues, [finding]);
    assert.equal(one("SELECT count(*) n FROM revisions")!.n, 0);
    retryJob(current());
    await tick(reviewer);
    await tick(fixture);
    await tick(fixture);
    assert.equal(current().status, "completed");
    assert.equal(one("SELECT count(*) n FROM articles")!.n, 1);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
