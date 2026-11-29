import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture } from "./fixture.ts";
import * as provider from "../server/provider.ts";

test("an existing incomplete review is diagnosed by GET, then resumed under the volume budget", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "encyclopedia-incomplete-"));
  process.env.DATA_DIR = dir;
  process.env.OPENAI_API_KEY = "fixture-only";
  const { db, search, one, run, retryJob, transaction } =
    await import("../server/db.ts");
  const { tick } = await import("../server/queue.ts");
  const { extendBudget } = await import("../server/budget.ts");
  try {
    const job = search("Solar System").jobId!;
    const current = () => one("SELECT * FROM jobs WHERE id=?", job)!;
    while (current().stage !== "Reviewing") await tick(fixture);
    const state = JSON.parse(current().state);
    run(
      "INSERT INTO calls(job_id,stage,created,status,reserved,response_id,cost) VALUES(?,'Reviewing',datetime('now'),'settled',0.1,'resp_original',2.84)",
      job,
    );
    run(
      "UPDATE jobs SET status='failed',error='OpenAI response ended with status incomplete.' WHERE id=?",
      job,
    );
    const methods: string[] = [];
    const limits: number[] = [];
    t.mock.method(
      globalThis,
      "fetch",
      async (url: URL | string, opts: RequestInit) => {
        methods.push(opts.method!);
        let completed = false;
        if (opts.method === "GET")
          assert.ok(String(url).endsWith("/resp_original"));
        else {
          const body = JSON.parse(String(opts.body));
          limits.push(body.max_output_tokens);
          completed = limits.length === 2;
          assert.equal(body.text.format.name, "reviewer");
        }
        const findings = Object.fromEntries(
          ["summary:1", "1.1:1"].map((k) => [
            k,
            {
              supported: true,
              reason: "Fixture evidence supports this claim.",
            },
          ]),
        );
        return Response.json({
          id: "resp_" + methods.length,
          object: "response",
          status: completed ? "completed" : "incomplete",
          max_output_tokens: limits.at(-1) ?? 7200,
          incomplete_details: completed
            ? null
            : { reason: "max_output_tokens" },
          output: [
            {
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify({
                    approved: true,
                    issues: [],
                    needsResearch: false,
                    findings,
                  }),
                  annotations: [],
                },
              ],
            },
          ],
          usage: {
            input_tokens: 150,
            output_tokens: 7200,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens_details: { reasoning_tokens: 7100 },
          },
        });
      },
    );
    retryJob(current());
    await tick(provider);
    assert.deepEqual(methods, ["GET"]);
    assert.deepEqual(JSON.parse(current().state).draft, state.draft);
    assert.equal(
      one("SELECT count(*) n FROM calls WHERE stage='Reviewing'")!.n,
      1,
    );
    assert.equal(
      one("SELECT cost FROM calls WHERE response_id='resp_original'")!.cost,
      2.84,
    );
    await tick(provider);
    assert.equal(current().status, "budget");
    assert.deepEqual(methods, ["GET"]);
    transaction(() => assert.ok(extendBudget(current(), 3)));
    await tick(provider);
    assert.equal(current().stage, "Reviewing");
    assert.equal(one("SELECT count(*) n FROM revisions")!.n, 0);
    await tick(provider);
    await tick(provider);
    assert.deepEqual(methods, ["GET", "POST", "POST"]);
    assert.deepEqual(limits, [25000, 50000]);
    assert.equal(current().status, "completed");
    assert.equal(
      one(
        "SELECT count(*) n FROM calls WHERE stage='Reviewing' AND status='settled'",
      )!.n,
      3,
    );
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("other incomplete reasons retain usage and never produce a verdict or automatic retry", async (t) => {
  process.env.OPENAI_API_KEY = "fixture-only";
  for (const reason of [
    "content_filter",
    "max_messages",
    undefined,
    "max_output_tokens",
  ]) {
    t.mock.method(globalThis, "fetch", async () =>
      Response.json({
        id: "resp_test",
        status: "incomplete",
        incomplete_details: { reason },
        max_output_tokens: 128000,
        output: [],
      }),
    );
    await assert.rejects(
      provider.perform(
        "Reviewing",
        {},
        { responseId: "resp_test", sent: () => assert.fail() },
      ),
      (err: any) =>
        err.definite === true &&
        err.usage.cost > 0 &&
        err.message.includes(reason ?? "unspecified"),
    );
    t.mock.restoreAll();
  }
});
