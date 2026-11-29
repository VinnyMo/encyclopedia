import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
process.umask(0o077);
export const dir = resolve(process.env.DATA_DIR || "data");
mkdirSync(resolve(dir, "covers"), { recursive: true, mode: 0o700 });
export const db = new DatabaseSync(resolve(dir, "library.sqlite"));
db.exec(
  "PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;",
);
export function transaction<T>(fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
transaction(() => {
  const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
  if (version > 2) throw new Error("Database requires a newer version");
  if (version === 0)
    db.exec(`
    CREATE TABLE owner(id INTEGER PRIMARY KEY CHECK(id=1), hash TEXT NOT NULL);
    CREATE TABLE sessions(token TEXT PRIMARY KEY,csrf TEXT NOT NULL,expires INTEGER NOT NULL);
    CREATE TABLE limits(kind TEXT PRIMARY KEY, start INTEGER NOT NULL, count INTEGER NOT NULL);
    CREATE TABLE articles(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,canonical TEXT NOT NULL UNIQUE,category TEXT NOT NULL,created TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '',cover INTEGER NOT NULL DEFAULT 0,published INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE revisions(id INTEGER PRIMARY KEY,article_id INTEGER NOT NULL REFERENCES articles,created TEXT NOT NULL,content TEXT NOT NULL,sources TEXT NOT NULL,metadata TEXT NOT NULL);
    CREATE INDEX revision_article ON revisions(article_id,id);
    CREATE TABLE aliases(term TEXT PRIMARY KEY,article_id INTEGER NOT NULL REFERENCES articles);
    CREATE VIRTUAL TABLE catalog USING fts5(title,body,tokenize='unicode61 remove_diacritics 2');
    CREATE TABLE jobs(id INTEGER PRIMARY KEY,kind TEXT NOT NULL,query TEXT NOT NULL,term TEXT NOT NULL,article_id INTEGER REFERENCES articles,stage TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'queued', state TEXT NOT NULL DEFAULT '{}',error TEXT NOT NULL DEFAULT '',attempts INTEGER NOT NULL DEFAULT 1,created TEXT NOT NULL,updated TEXT NOT NULL);
    CREATE INDEX jobs_queue ON jobs(status,id);
    CREATE TABLE history(id INTEGER PRIMARY KEY,query TEXT NOT NULL,created TEXT NOT NULL,job_id INTEGER REFERENCES jobs,article_id INTEGER REFERENCES articles);
    CREATE TABLE stages(id INTEGER PRIMARY KEY,job_id INTEGER NOT NULL REFERENCES jobs,stage TEXT NOT NULL,created TEXT NOT NULL);
    CREATE TABLE calls(id INTEGER PRIMARY KEY,job_id INTEGER NOT NULL REFERENCES jobs,stage TEXT NOT NULL,model TEXT NOT NULL DEFAULT '',created TEXT NOT NULL,status TEXT NOT NULL,reserved REAL NOT NULL,response_id TEXT,duration INTEGER NOT NULL DEFAULT 0,input INTEGER NOT NULL DEFAULT 0,output INTEGER NOT NULL DEFAULT 0,cached INTEGER NOT NULL DEFAULT 0,searches INTEGER NOT NULL DEFAULT 0,images INTEGER NOT NULL DEFAULT 0,cost REAL NOT NULL DEFAULT 0,retries INTEGER NOT NULL DEFAULT 0);
    PRAGMA user_version=1;
  `);
  if (version < 2)
    db.exec(`
    ALTER TABLE articles ADD COLUMN allowance INTEGER NOT NULL DEFAULT 3;
    ALTER TABLE jobs ADD COLUMN allowance INTEGER NOT NULL DEFAULT 3;
    ALTER TABLE jobs ADD COLUMN required_usd REAL NOT NULL DEFAULT 0;
    CREATE INDEX calls_job ON calls(job_id);
    PRAGMA user_version=2;
  `);
});
type Row = Record<string, any>;
export const one = (sql: string, ...params: SQLInputValue[]) =>
  db.prepare(sql).get(...params) as Row | undefined;
export const all = (sql: string, ...params: SQLInputValue[]) =>
  db.prepare(sql).all(...params) as Row[];
export const run = (sql: string, ...params: SQLInputValue[]) =>
  db.prepare(sql).run(...params);
export const now = () => new Date().toISOString();
export const norm = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
export function setting(
  key: string,
  fallback: number,
  min = 0,
  max = Infinity,
) {
  const n = Number(process.env[key] ?? fallback);
  if (!Number.isFinite(n) || n < min || n > max)
    throw new Error("Invalid " + key);
  return n;
}
export function candidates(q: string) {
  const terms = norm(q).split(" ").filter(Boolean).slice(0, 16);
  if (!terms.length) return [];
  return all(
    "SELECT a.* FROM catalog JOIN articles a ON a.id=catalog.rowid WHERE catalog MATCH ? ORDER BY rank LIMIT 12",
    terms.map((t) => '"' + t + '"*').join(" OR "),
  );
}
export function enqueue(kind: string, query: string, id: number | null = null) {
  const stage = kind === "cover" ? "Illustrating" : "Identifying topic";
  return Number(
    run(
      "INSERT INTO jobs(kind,query,term,article_id,stage,created,updated) VALUES(?,?,?,?,?,?,?)",
      kind,
      query,
      norm(query),
      id,
      stage,
      now(),
      now(),
    ).lastInsertRowid,
  );
}
export function search(query: string) {
  return transaction(() => {
    const term = norm(query);
    const hit = one(
      "SELECT a.id FROM aliases x JOIN articles a ON x.article_id=a.id WHERE x.term=? AND a.published=1",
      term,
    );
    const pending = hit
      ? null
      : one(
          "SELECT id FROM jobs WHERE term=? AND kind='article' AND status IN ('queued','running','clarify','budget') ORDER BY id DESC LIMIT 1",
          term,
        );
    const jobId = hit ? null : (pending?.id ?? enqueue("article", query));
    run(
      "INSERT INTO history(query,created,job_id,article_id) VALUES(?,?,?,?)",
      query,
      now(),
      jobId,
      hit?.id ?? null,
    );
    return hit ? { articleId: hit.id } : { jobId };
  });
}

// Recover details from a settled review when an older worker saved only a generic failure.
export function retryJob(job: Record<string, any>) {
  const state = JSON.parse(job.state);
  if (
    job.stage === "Reviewing" &&
    [
      "Revision still requires editorial corrections",
      "OpenAI response ended with status incomplete.",
    ].includes(job.error)
  ) {
    state.replayReviewId = one(
      "SELECT response_id FROM calls WHERE job_id=? AND stage='Reviewing' AND status='settled' ORDER BY id DESC LIMIT 1",
      job.id,
    )?.response_id;
  }
  run(
    "UPDATE jobs SET state=?,status='queued',error='',attempts=attempts+1,updated=? WHERE id=?",
    JSON.stringify(state),
    now(),
    job.id,
  );
}

export function updateArticle(article: Row) {
  const pending = one(
    "SELECT id FROM jobs WHERE article_id=? AND json_extract(state,'$.refresh')=1 AND status IN ('queued','running','budget')",
    article.id,
  );
  if (pending) return pending.id;
  const id = enqueue("article", article.title, article.id);
  run(
    "UPDATE jobs SET stage='Researching',state=? WHERE id=?",
    JSON.stringify({
      refresh: true,
      title: article.title,
      category: article.category,
    }),
    id,
  );
  return id;
}

export function scopeDecision(revision: Row) {
  const review = JSON.parse(revision.metadata).review;
  if (review && Object.hasOwn(review, "split"))
    return { assessed: true, proposal: review.split };
  const check = one(
    "SELECT state FROM jobs WHERE kind='scope' AND status='completed' AND article_id=? AND json_extract(state,'$.edition')=? ORDER BY id DESC LIMIT 1",
    revision.article_id,
    revision.id,
  );
  return {
    assessed: !!check,
    proposal: check ? JSON.parse(check.state).proposal : null,
  };
}

export function splitOptions(revision: number) {
  const job = one(
    "SELECT id,status,state,error FROM jobs WHERE kind='split-options' AND json_extract(state,'$.edition')=? ORDER BY id DESC LIMIT 1",
    revision,
  );
  return {
    jobId: job?.id,
    status: job?.status,
    error: job?.error,
    options: (job?.status === "completed"
      ? JSON.parse(job.state).options
      : []) as { title: string; reason: string }[],
  };
}
