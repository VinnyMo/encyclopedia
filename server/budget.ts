// Callers reserve work and approve increases inside a SQLite write transaction.
import { one, run, now } from "./db.ts";
type Job = { id?: number; article_id?: number | null };
export function budgetFor(job: Job) {
  const params = job.article_id ? [job.article_id] : [job.id!];
  const limit = job.article_id
    ? one("SELECT allowance FROM articles WHERE id=?", ...params)
    : one("SELECT allowance FROM jobs WHERE id=?", ...params);
  const totals = one(
    `SELECT COALESCE(SUM(CASE WHEN c.status='settled' THEN c.cost ELSE c.reserved END),0) AS estimate
    FROM calls c JOIN jobs j ON c.job_id=j.id WHERE ${job.article_id ? "j.article_id" : "j.id"}=?`,
    ...params,
  )!;
  return {
    allowance: Number(limit!.allowance),
    estimate: Number(totals.estimate),
  };
}
export function extendBudget(
  job: Job & { status?: string },
  expected: unknown,
) {
  if (job.status !== "budget" || budgetFor(job).allowance !== expected)
    return false;
  if (job.article_id) {
    run("UPDATE articles SET allowance=allowance+3 WHERE id=?", job.article_id);
    run(
      "UPDATE jobs SET status='queued',error='',updated=? WHERE article_id=? AND status='budget'",
      now(),
      job.article_id,
    );
  } else {
    run(
      "UPDATE jobs SET allowance=allowance+3,status='queued',error='',updated=? WHERE id=?",
      now(),
      job.id!,
    );
  }
  return true;
}
