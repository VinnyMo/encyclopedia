import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture } from "./fixture.ts";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "encyclopedia-tests-"));
const { db, one, all, run, search, candidates, enqueue } =
  await import("../server/db.ts");
const { tick, recover } = await import("../server/queue.ts");
async function drain() {
  for (let i = 0; i < 60; i++) if (!(await tick(fixture))) return;
  throw Error("Queue did not settle");
}
test("Private collection lifecycle with deterministic provider fixtures", async (t) => {
  await t.test(
    "empty, submitted once, normalized, reviewed, corrected, illustrated and published",
    async () => {
      assert.equal(one("SELECT count(*) n FROM articles")!.n, 0);
      const first = search("rihmann hypotheis");
      assert.deepEqual(search("rihmann hypotheis"), first);
      await tick(fixture);
      assert.equal(one("SELECT published FROM articles")!.published, 0);
      await drain();
      const a = one("SELECT * FROM articles")!;
      assert.equal(a.title, "Riemann Hypothesis");
      assert.equal(a.published, 1);
      assert.equal(a.cover, 1);
      assert.equal(
        readFileSync(join(process.env.DATA_DIR!, "covers", "1.webp")).toString(
          "ascii",
          8,
          12,
        ),
        "WEBP",
      );
      assert.equal(candidates("riem")[0].id, a.id);
      assert.equal(
        one("SELECT count(*) n FROM calls WHERE stage='Reviewing'")!.n,
        2,
      );
      assert.equal(
        JSON.parse(one("SELECT sources FROM revisions")!.sources)[0].title,
        "Demonstration fixture",
      );
      const n = one("SELECT count(*) n FROM calls")!.n;
      assert.deepEqual(search("Riemann Hypothesis"), { articleId: 1 });
      await drain();
      assert.equal(one("SELECT count(*) n FROM calls")!.n, n);
    },
  );
  await t.test(
    "new wording can revisit or expand, preserving earlier revision and order",
    async () => {
      search("what is the Riemann hypothesis");
      await drain();
      assert.equal(one("SELECT count(*) n FROM revisions")!.n, 1);
      search("why does time slow down near black holes");
      await drain();
      const original = all("SELECT id,created FROM articles ORDER BY id");
      search("expand on the zeta function");
      await drain();
      assert.equal(
        one("SELECT count(*) n FROM revisions WHERE article_id=1")!.n,
        2,
      );
      assert.deepEqual(
        all("SELECT id,created FROM articles ORDER BY id"),
        original,
      );
    },
  );
  await t.test(
    "ambiguous query holds, explicit choice resolves, future queries can choose differently",
    async () => {
      const { jobId } = search("Mercury");
      await drain();
      const j = one("SELECT * FROM jobs WHERE id=?", jobId)!;
      assert.equal(j.status, "clarify");
      run(
        "UPDATE jobs SET state=?,status='queued' WHERE id=?",
        JSON.stringify({ ...JSON.parse(j.state), choice: "Mercury (planet)" }),
        jobId,
      );
      await drain();
      assert.equal(
        one("SELECT published FROM articles WHERE title='Mercury (planet)'")!
          .published,
        1,
      );
      assert.ok(search("Mercury").jobId);
      await drain();
    },
  );
  await t.test("preflight limits hold before creating a request", async () => {
    const id = enqueue("cover", "Cover", 1);
    process.env.SMOKE_LIMIT_USD = "0";
    await drain();
    assert.match(one("SELECT error FROM jobs WHERE id=?", id)!.error, /limit/);
    assert.equal(one("SELECT count(*) n FROM calls WHERE job_id=?", id)!.n, 0);
    delete process.env.SMOKE_LIMIT_USD;
  });
  await t.test(
    "unknown paid result is stranded with its reservation, recoverable response is retrieved",
    async () => {
      const id = enqueue("article", "result unknown");
      await tick({
        ...fixture,
        perform: async () => {
          throw Error("Unknown transport result");
        },
      });
      assert.equal(
        one("SELECT status FROM calls WHERE job_id=?", id)!.status,
        "uncertain",
      );
      const resume = enqueue("article", "restore time question");
      run("UPDATE jobs SET status='running' WHERE id=?", resume);
      run(
        "INSERT INTO calls(job_id,stage,created,status,reserved,response_id) VALUES(?,'Identifying topic',datetime('now'),'open',0.02,'resp_saved')",
        resume,
      );
      recover();
      await tick({
        ...fixture,
        async perform(s, i, h) {
          assert.equal(h.responseId, "resp_saved");
          return fixture.perform(s, i, h);
        },
      });
      assert.equal(
        one("SELECT count(*) n FROM calls WHERE job_id=?", resume)!.n,
        1,
      );
    },
  );
  db.close();
  rmSync(process.env.DATA_DIR!, { recursive: true });
});
