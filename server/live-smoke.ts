import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";

const match = /^--budget-usd=(0\.[0-9]{1,2}|[12](?:\.[0-9]{1,2})?)$/.exec(
  process.argv[2] ?? "",
);
const budget = Number(match?.[1]);
const resume = process.argv[3]?.match(/^--resume=(live-[a-zA-Z0-9]{6})$/)?.[1];
if (
  process.argv.length !== (resume ? 4 : 3) ||
  !match ||
  budget <= 0 ||
  budget > 2
) {
  console.error(
    "Supply --budget-usd=0.75 (example). The live test requires an explicit positive USD allowance up to 2.00.",
  );
  process.exit(2);
}
if (!process.env.OPENAI_API_KEY?.trim()) {
  console.error("A worker API key is required for the live integration test.");
  process.exit(2);
}
process.umask(0o077);
const root = resolve(process.env.DATA_DIR || tmpdir(), "smoke-runs");
mkdirSync(root, { recursive: true, mode: 0o700 });
const isolated = resume ? join(root, resume) : mkdtempSync(join(root, "live-"));
if (resume) {
  if (realpathSync(isolated) !== join(realpathSync(root), resume))
    throw new Error("Invalid smoke directory.");
  const receipt = JSON.parse(
    readFileSync(join(isolated, "receipt.json"), "utf8"),
  );
  if (
    receipt.passed !== false ||
    receipt.budgetUSD !== budget ||
    receipt.usage.heldUSD !== 0
  )
    throw new Error(
      "Resume requires a failed, fully settled run under its original allowance.",
    );
}
process.env.DATA_DIR = isolated;
for (const variable of [
  "ARTICLE_LIMIT_USD",
  "DAILY_LIMIT_USD",
  "MONTHLY_LIMIT_USD",
]) {
  const configured = Number(process.env[variable] ?? budget);
  if (!Number.isFinite(configured) || configured < 0)
    throw new Error("Invalid configured spending limit.");
  process.env[variable] = String(Math.min(budget, configured));
}
process.env.MAX_ATTEMPTS = "1";
console.log("Private live test directory: " + isolated);

const { db, search, all, one, transaction, run } = await import("./db.ts");
const { tick } = await import("./queue.ts");
const provider = await import("./provider.ts");
const query = "Why do total lunar eclipses often look red?";
if (resume) {
  transaction(() => {
    if (one("SELECT id FROM calls WHERE status!='settled' LIMIT 1"))
      throw new Error("Unsettled provider charges require reconciliation.");
    const job = one("SELECT * FROM jobs WHERE kind='article'");
    if (
      !job ||
      job.query !== query ||
      job.status !== "failed" ||
      job.stage !== "Reviewing" ||
      job.attempts !== 1 ||
      job.error !== "Review omitted required passage and citation checks."
    )
      throw new Error("This run has no eligible incomplete review to resume.");
    assert.ok(
      JSON.parse(job.state).draft &&
        JSON.parse(job.state).research?.sources?.length,
    );
    run(
      "UPDATE jobs SET status='queued', attempts=attempts+1, error='' WHERE id=?",
      job.id,
    );
  });
} else {
  const first = search(query);
  assert.ok(first.jobId);
}
for (let i = 0; i < 12; i++) {
  const pending = one(
    "SELECT stage FROM jobs WHERE status='queued' ORDER BY id LIMIT 1",
  );
  if (!pending) break;
  console.log("Running " + pending.stage);
  if (!(await tick(provider))) break;
}
const jobs = all("SELECT id,kind,stage,status,error FROM jobs ORDER BY id");
const usage = one(
  "SELECT COUNT(*) calls,COALESCE(SUM(cost),0) estimateUSD,COALESCE(SUM(CASE WHEN status!='settled' THEN reserved ELSE 0 END),0) heldUSD FROM calls",
);
const volume = one(
  "SELECT id,published,cover FROM articles ORDER BY id LIMIT 1",
);
let passed = false;
try {
  assert.equal(jobs.length, 2);
  assert.ok(jobs.every((j) => j.status === "completed"));
  assert.ok(volume?.published && volume.cover);
  assert.equal(search(query).articleId, volume.id);
  const edition = one(
    "SELECT content,sources FROM revisions WHERE article_id=?",
    volume.id,
  )!;
  const sources = JSON.parse(edition.sources);
  provider.validateContent(JSON.parse(edition.content), sources.length);
  assert.ok(
    sources.length &&
      sources.every((s: any) => s.annotations.length && s.evidence.length),
  );
  db.close();
  const reopened = new DatabaseSync(join(isolated, "library.sqlite"), {
    readOnly: true,
  });
  try {
    assert.equal(
      reopened.prepare("SELECT count(*) count FROM revisions").get()?.count,
      1,
    );
  } finally {
    reopened.close();
  }
  const image = readFileSync(join(isolated, "covers", volume.id + ".webp"));
  assert.equal(image.toString("ascii", 8, 12), "WEBP");
  passed = true;
} catch {
  console.error(
    "The live run did not meet all editorial, cover and persistence checks. Inspect the private test receipt before another paid run.",
  );
  process.exitCode = 1;
}
const receipt = {
  created: new Date().toISOString(),
  passed,
  budgetUSD: budget,
  jobs,
  usage,
};
writeFileSync(
  join(isolated, resume ? "receipt-resumed.json" : "receipt.json"),
  JSON.stringify(receipt, null, 2) + "\n",
  { mode: 0o600 },
);
console.log(JSON.stringify(receipt));
