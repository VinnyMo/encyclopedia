import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fixture } from "./fixture.ts";

test("resume a settled incomplete review against its original ledger, then finish the independent cover", async () => {
  const root = mkdtempSync(join(tmpdir(), "encyclopedia-resume-"));
  const dir = join(root, "smoke-runs", "live-test12");
  mkdirSync(dir, { recursive: true });
  process.env.DATA_DIR = dir;
  const { db, run, one, search } = await import("../server/db.ts");
  const { tick } = await import("../server/queue.ts");
  try {
    search("Why do total lunar eclipses often look red?");
    while (
      !one(
        "SELECT 1 FROM jobs WHERE kind='article' AND stage='Reviewing' AND json_extract(state,'$.corrections')=1",
      )
    )
      assert.ok(await tick(fixture));
    const job = one("SELECT * FROM jobs WHERE kind='article'")!;
    const state = JSON.parse(job.state);
    state.research.sources[0].annotations = [{ type: "url_citation" }];
    state.research.sources[0].evidence = [
      { quote: "Demonstration fixture only." },
    ];
    run(
      "UPDATE jobs SET state=?,status='failed',error='Review omitted required passage and citation checks.' WHERE id=?",
      JSON.stringify(state),
      job.id,
    );
    const before = one("SELECT count(*) n FROM calls")!.n;
    const receipt = JSON.stringify({
      passed: false,
      budgetUSD: 0.75,
      usage: { heldUSD: 0 },
    });
    writeFileSync(join(dir, "receipt.json"), receipt);
    const mock = join(root, "mock.mjs");
    writeFileSync(
      mock,
      `
      import assert from 'node:assert/strict';
      globalThis.fetch=async(url,opts)=>{
        const b=JSON.parse(opts.body);
        if(String(url).endsWith('/images/generations'))return Response.json({created:1,data:[{b64_json:'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA'}]});
        assert.equal(b.text.format.name,'reviewer');
        const checks=b.text.format.schema.properties.findings;
        assert.deepEqual(checks.required,['summary:1','1.1:1']);
        assert.deepEqual(Object.keys(checks.properties),checks.required);
        assert.deepEqual(JSON.parse(b.input).checklist,checks.required);
        assert.equal(checks.additionalProperties,false);
        const findings=Object.fromEntries(checks.required.map(k=>[k,{supported:true,reason:'Fixture check.'}]));
        return Response.json({id:'resp_test',object:'response',status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify({approved:true,issues:[],findings}),annotations:[]}]}]});
      };
    `,
    );
    const args = [
      "--experimental-strip-types",
      "--import",
      mock,
      "server/live-smoke.ts",
      "--budget-usd=0.75",
      "--resume=live-test12",
    ];
    const env = { ...process.env, DATA_DIR: root, OPENAI_API_KEY: "test-only" };
    const execute = () =>
      spawnSync(process.execPath, args, { env, encoding: "utf8" });
    const resumed = execute();
    assert.equal(resumed.status, 0, resumed.stderr + resumed.stdout);
    const result = JSON.parse(
      readFileSync(join(dir, "receipt-resumed.json"), "utf8"),
    );
    assert.equal(result.passed, true);
    assert.equal(result.usage.calls, before + 2);
    assert.equal(readFileSync(join(dir, "receipt.json"), "utf8"), receipt);
    assert.notEqual(execute().status, 0);
    assert.equal(one("SELECT count(*) n FROM calls")!.n, before + 2);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
