import { prose, sentences } from "./passages.ts";
import { extendBudget, budgetFor } from "./budget.ts";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve } from "node:path";
import {
  all,
  candidates,
  dir,
  enqueue,
  norm,
  now,
  one,
  run,
  search,
  setting,
  transaction,
  retryJob,
  updateArticle,
  scopeDecision,
  splitOptions,
} from "./db.ts";
import { allowed, digest, session, valid } from "./auth.ts";
const port = setting("PORT", 4783, 1, 65535),
  origin = process.env.ORIGIN || "https://encyclopedia.vincentmossman.com";
const production = new URL(origin).protocol === "https:";
if (!production && new URL(origin).hostname !== "127.0.0.1")
  throw new Error("Use HTTPS or a local loopback origin");
const cookie = production ? "__Host-encyclopedia" : "encyclopedia-dev";
const cookieAttrs =
  "; Path=/; HttpOnly; SameSite=Strict" + (production ? "; Secure" : "");
class Failure extends Error {
  code: number;
  constructor(code: number, msg: string) {
    super(msg);
    this.code = code;
  }
}
function reject(code: number, msg: string): never {
  throw new Failure(code, msg);
}
function json(res: ServerResponse, data: unknown) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(data));
}
async function body(req: IncomingMessage) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json")
    reject(415, "Send JSON");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > 8192) reject(413, "Request too large");
    chunks.push(part);
  }
  try {
    const b = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (!b || typeof b !== "object" || Array.isArray(b)) throw Error();
    return b;
  } catch {
    reject(400, "Invalid JSON");
  }
}
const dist = resolve("dist");
const mime: Record<string, string> = {
  ".txt": "text/plain; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};
async function file(res: ServerResponse, path: string) {
  try {
    if (!(await stat(path)).isFile()) reject(404, "File missing");
    const bytes = await readFile(path);
    res.setHeader(
      "Content-Type",
      mime[extname(path)] || "application/octet-stream",
    );
    res.end(bytes);
  } catch {
    reject(404, "File missing");
  }
}
function jobView(j: Record<string, any>) {
  const {
    followupId,
    choices = [],
    review,
    research,
    draft,
    breadthPasses,
  } = JSON.parse(j.state);
  const stages = all(
    "SELECT stage,count(*) AS count FROM stages WHERE job_id=? GROUP BY stage",
    j.id,
  );
  const uncertain = !!one(
    "SELECT 1 FROM calls WHERE job_id=? AND status='uncertain' LIMIT 1",
    j.id,
  );
  let typicalMs: number | undefined;
  if (j.status === "running") {
    const sample = all(
      `SELECT job_id,duration FROM calls WHERE stage=? AND job_id<>?
      AND status='settled' AND duration>0 AND output>0
      AND model=(SELECT model FROM calls WHERE job_id=? AND stage=? AND status='open' ORDER BY id DESC LIMIT 1)
      ORDER BY id DESC LIMIT 24`,
      j.stage,
      j.id,
      j.id,
      j.stage,
    );
    if (new Set(sample.map((row) => row.job_id)).size >= 3) {
      const times = sample
        .map((row) => Number(row.duration))
        .sort((a, b) => a - b);
      typicalMs =
        (times[Math.floor(times.length / 2)] +
          times[Math.floor((times.length - 1) / 2)]) /
        2;
    }
  }
  return {
    uncertain,
    typicalMs,
    followupId,
    updated: j.updated,
    sources: research?.sources?.length ?? 0,
    hasDraft: !!draft,
    broadening: Boolean(breadthPasses && !draft),
    budget: j.status === "budget" ? budgetFor(j) : undefined,
    issues:
      j.stage === "Editing" && j.status === "failed"
        ? review?.issues
        : undefined,
    id: j.id,
    query: j.query,
    stage: j.stage,
    status: j.status,
    error: j.error,
    kind: j.kind,
    article_id: j.article_id,
    choices,
    stages,
  };
}
async function route(req: IncomingMessage, res: ServerResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
  );
  const url = new URL(req.url || "/", origin),
    path = url.pathname,
    method = req.method;
  if (method === "GET" && path === "/api/health")
    return json(res, { ok: !!one("SELECT 1") });
  if (!path.startsWith("/api/")) {
    if (method !== "GET") reject(405, "Method unavailable");
    if (/^\/assets\/[a-zA-Z0-9_.-]+$/.test(path)) return file(res, dist + path);
    if (path === "/" || /^\/articles\/\d+\/?$/.test(path) || path === "/usage")
      return file(res, dist + "/index.html");
    reject(404, "Page missing");
  }
  const token = req.headers.cookie
    ?.split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(cookie + "="))
    ?.slice(cookie.length + 1);
  const user =
    token &&
    one(
      "SELECT * FROM sessions WHERE token=? AND expires>?",
      digest(token),
      Date.now(),
    );
  if (method === "GET" && path === "/api/session")
    return json(res, { authenticated: !!user, csrf: user ? user.csrf : null });
  if (method === "POST" && req.headers.origin !== origin)
    reject(403, "Invalid request origin");
  if (method === "POST" && path === "/api/login") {
    if (!allowed("login", 20, 15 * 60000))
      reject(429, "Too many sign-in attempts. Try again later.");
    const b = await body(req);
    if (
      typeof b.password !== "string" ||
      b.password.length > 1024 ||
      !(await valid(b.password))
    )
      reject(401, "Invalid owner password");
    const s = session();
    res.setHeader(
      "Set-Cookie",
      cookie + "=" + s.token + cookieAttrs + "; Max-Age=604800",
    );
    return json(res, { authenticated: true, csrf: s.csrf });
  }
  if (!user) reject(401, "Sign in to your library");
  if (method === "POST" && req.headers["x-csrf-token"] !== user.csrf)
    reject(403, "Session token invalid");
  if (method === "POST") {
    const b = await body(req);
    if (path === "/api/logout") {
      run("DELETE FROM sessions WHERE token=?", user.token);
      res.setHeader("Set-Cookie", cookie + "=" + cookieAttrs + "; Max-Age=0");
      return json(res, {});
    }
    if (!allowed("mutations", 90, 60000))
      reject(429, "Please wait before continuing");
    if (path === "/api/search") {
      if (typeof b.query !== "string" || b.query.length > 512 || !norm(b.query))
        reject(400, "Enter a topic or question (up to 512 characters)");
      return json(res, search(b.query));
    }
    const action = path.match(
      /^\/api\/jobs\/(\d+)\/(cancel|retry|clarify|fund)$/,
    );
    if (action)
      return json(
        res,
        transaction(() => {
          const job = one("SELECT * FROM jobs WHERE id=?", action[1]);
          if (!job) reject(404, "Job missing");
          if (action[2] === "fund") {
            if (!extendBudget(job, b.allowance))
              reject(
                409,
                "This budget changed. Refresh to see the current allowance.",
              );
          } else if (action[2] === "cancel") {
            if (
              !["queued", "running", "clarify", "budget"].includes(job.status)
            )
              reject(409, "Job already stopped");
            run(
              "UPDATE jobs SET status=CASE WHEN status='running' THEN 'cancelling' ELSE 'cancelled' END,updated=? WHERE id=?",
              now(),
              job.id,
            );
          } else if (action[2] === "retry") {
            if (!["failed", "cancelled"].includes(job.status))
              reject(409, "Retry unavailable");
            if (
              one(
                "SELECT 1 FROM calls WHERE job_id=? AND status='uncertain'",
                job.id,
              ) &&
              b.confirmAdditionalCharge !== true
            )
              reject(
                409,
                "Confirm the possible additional charge to retry this job",
              );
            if (
              one(
                "SELECT 1 FROM calls WHERE job_id=? AND status='open' AND response_id IS NULL",
                job.id,
              )
            )
              reject(409, "Wait for the active provider request");
            retryJob(job);
          } else {
            const state = JSON.parse(job.state);
            if (job.status !== "clarify" || !state.choices.includes(b.choice))
              reject(400, "Select one of the offered topics");
            run(
              "UPDATE jobs SET state=?,status='queued',updated=? WHERE id=?",
              JSON.stringify({ ...state, choice: b.choice, choices: [] }),
              now(),
              job.id,
            );
          }
          return { jobId: job.id };
        }),
      );
    if (path === "/api/jobs/clear-cancelled") {
      run(
        "UPDATE jobs SET state=json_set(state,'$.dismissed',1) WHERE status='cancelled'",
      );
      return json(res, {});
    }
    const split = path.match(
      /^\/api\/articles\/(\d+)\/(scope|split|split-options)$/,
    );
    if (split)
      return json(
        res,
        transaction(() => {
          const a = one(
            "SELECT * FROM articles WHERE id=? AND published=1",
            split[1],
          );
          const r = one(
            "SELECT * FROM revisions WHERE article_id=? ORDER BY id DESC LIMIT 1",
            split[1],
          );
          if (!a || !r || r.id !== b.revision)
            reject(
              409,
              "Reload the current edition before reviewing its scope.",
            );
          const decision = scopeDecision(r);
          if (split[2] === "scope") {
            if (decision.assessed)
              reject(409, "Scope review is complete. Reload to view it.");
            const pending = one(
              "SELECT id FROM jobs WHERE kind='scope' AND article_id=? AND json_extract(state,'$.edition')=? AND status IN ('queued','running','budget')",
              a.id,
              r.id,
            );
            if (pending) return { jobId: pending.id };
            const id = enqueue("scope", a.title, a.id);
            run(
              "UPDATE jobs SET stage='Assessing scope',state=? WHERE id=?",
              JSON.stringify({ edition: r.id }),
              id,
            );
            return { jobId: id };
          }
          const saved = splitOptions(r.id);
          if (split[2] === "split-options") {
            if (!decision.assessed || decision.proposal)
              reject(409, "This edition does not have a keep recommendation.");
            if (saved.jobId && saved.status !== "cancelled") return saved;
            const id = enqueue("split-options", a.title, a.id);
            run(
              "UPDATE jobs SET stage='Proposing split titles',state=? WHERE id=?",
              JSON.stringify({ edition: r.id }),
              id,
            );
            return splitOptions(r.id);
          }
          const plan =
            decision.proposal ??
            (decision.assessed
              ? saved.options.find((o) => o.title === b.title)
              : undefined);
          if (b.title !== undefined && plan?.title !== b.title)
            reject(409, "Select a suggested title for the current edition.");
          if (!plan || norm(plan.title) === a.canonical)
            reject(
              409,
              "This edition has no distinct companion recommendation.",
            );
          const existing = one(
            "SELECT id,json_extract(state,'$.splitBrief.companion') AS companion FROM jobs WHERE json_extract(state,'$.splitBrief.edition')=? AND json_extract(state,'$.splitBrief.role')='companion' AND status!='cancelled' ORDER BY id DESC LIMIT 1",
            r.id,
          );
          if (existing && existing.companion !== plan.title)
            reject(
              409,
              "A different split is already underway for this edition.",
            );
          if (existing) return { jobId: existing.id };
          const id = enqueue("article", plan.title);
          run(
            "UPDATE jobs SET state=? WHERE id=?",
            JSON.stringify({
              splitBrief: {
                role: "companion",
                edition: r.id,
                originId: a.id,
                original: a.title,
                companion: plan.title,
                reason: plan.reason,
              },
            }),
            id,
          );
          return { jobId: id };
        }),
      );
    const selected = path.match(/^\/api\/articles\/(\d+)\/sentence$/);
    if (selected)
      return json(
        res,
        transaction(() => {
          const a = one(
            "SELECT * FROM articles WHERE id=? AND published=1",
            selected[1],
          );
          const r = one(
            "SELECT id,content FROM revisions WHERE article_id=? ORDER BY id DESC LIMIT 1",
            selected[1],
          );
          if (!a || !r) reject(404, "Published volume missing");
          if (r.id !== b.revision)
            reject(
              409,
              "A newer edition is available. Reload the article to select a sentence.",
            );
          const draft = JSON.parse(r.content);
          const overview = b.section === -1;
          if (
            ![b.section, b.paragraph, b.index].every(Number.isSafeInteger) ||
            b.index < 0 ||
            !(overview
              ? b.action === "reconsider" && b.paragraph === 0
              : ["expand", "visualize", "ask"].includes(b.action))
          )
            reject(400, "Invalid sentence action");
          const section = draft.sections[b.section];
          const paragraph = overview
            ? { text: draft.summary, citations: draft.summaryCitations }
            : section?.paragraphs[b.paragraph];
          const sentence =
            paragraph &&
            sentences(prose(paragraph.text, paragraph.citations))[
              b.index
            ]?.trim();
          if (!sentence || sentence !== b.sentence)
            reject(
              409,
              "The selected passage has changed. Reload the article.",
            );
          if (
            b.action === "ask" &&
            (typeof b.question !== "string" ||
              !b.question.trim() ||
              b.question.length > 512)
          )
            reject(400, "Enter a question of up to 512 characters.");
          const selection = {
            action: b.action,
            originId: a.id,
            originTitle: a.title,
            revision: r.id,
            heading: section?.heading ?? "",
            sentence,
            question: b.action === "ask" ? b.question.trim() : undefined,
          };
          const stage =
            b.action === "ask"
              ? "Identifying topic"
              : b.action === "visualize"
                ? "Finding a figure"
                : "Researching";
          const query =
            selection.question ??
            b.action + " · " + (selection.heading || a.title);
          const pending = one(
            "SELECT id FROM jobs WHERE json_extract(state,'$.selection')=? AND status IN ('running','queued','clarify','budget')",
            JSON.stringify(selection),
          );
          if (pending) return { jobId: pending.id };
          const id = enqueue(
            b.action === "visualize" ? "figure" : "article",
            query,
            b.action === "ask" ? null : a.id,
          );
          run(
            "UPDATE jobs SET stage=?,state=? WHERE id=?",
            stage,
            JSON.stringify({ selection, title: a.title, category: a.category }),
            id,
          );
          return { jobId: id };
        }),
      );
    const update = path.match(/^\/api\/articles\/(\d+)\/update$/);
    if (update)
      return json(
        res,
        transaction(() => {
          const article = one(
            "SELECT * FROM articles WHERE id=? AND published=1",
            update[1],
          );
          if (!article) reject(404, "Published volume missing");
          return { jobId: updateArticle(article) };
        }),
      );
    const cover = path.match(/^\/api\/articles\/(\d+)\/cover$/);
    if (cover)
      return json(
        res,
        transaction(() => {
          const a = one("SELECT * FROM articles WHERE id=?", cover[1]);
          if (!a) reject(404, "Volume missing");
          const pending = one(
            "SELECT id FROM jobs WHERE article_id=? AND kind='cover' AND status IN ('queued','running','budget')",
            a.id,
          );
          return { jobId: pending?.id ?? enqueue("cover", a.title, a.id) };
        }),
      );
    reject(404, "Action missing");
  }
  if (method !== "GET") reject(405, "Method unavailable");
  if (path === "/api/library") {
    const page = Number(url.searchParams.get("page") || 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 1e7)
      reject(400, "Invalid page");
    const jobs = all(
      "SELECT * FROM jobs WHERE (status!='cancelled' OR json_extract(state,'$.dismissed') IS NULL) AND (status!='completed' OR id IN (SELECT id FROM jobs ORDER BY id DESC LIMIT 12) OR id=?) ORDER BY (id=?) DESC,id DESC LIMIT 80",
      Number(url.searchParams.get("job")) || 0,
      Number(url.searchParams.get("job")) || 0,
    );
    return json(res, {
      articles: all(
        "SELECT * FROM articles ORDER BY id LIMIT 24 OFFSET ?",
        (page - 1) * 24,
      ),
      total: one("SELECT count(*) n FROM articles")!.n,
      jobs: jobs.map(jobView),
      pageSize: 24,
    });
  }
  if (path === "/api/suggest")
    return json(res, {
      articles: candidates((url.searchParams.get("q") || "").slice(0, 512))
        .filter((a) => a.published)
        .slice(0, 8),
    });
  if (path === "/api/usage")
    return json(res, {
      rows: all(
        "SELECT stage,count(*) calls,sum(input) input,sum(output) output,sum(cached) cached,sum(searches) searches,sum(images) images,sum(cost) cost,sum(duration) duration,sum(retries) retries FROM calls GROUP BY stage",
      ),
      reserved: one(
        "SELECT coalesce(sum(reserved),0) n FROM calls WHERE status!='settled'",
      )!.n,
    });
  const optionsPath = path.match(/^\/api\/articles\/(\d+)\/split-options$/);
  if (optionsPath) {
    const revision = one(
      "SELECT max(id) AS id FROM revisions WHERE article_id=?",
      optionsPath[1],
    )?.id;
    if (!revision || revision !== Number(url.searchParams.get("revision")))
      reject(409, "Reload the current edition to view split options.");
    return json(res, splitOptions(revision));
  }
  const figureFile = path.match(
    /^\/api\/figures\/([a-f0-9]{64}\.(?:jpg|png|webp))$/,
  );
  if (figureFile) return file(res, resolve(dir, "figures", figureFile[1]));
  const match = path.match(/^\/api\/(articles|covers)\/(\d+)$/);
  if (match) {
    const a = one("SELECT * FROM articles WHERE id=?", match[2]);
    if (!a) reject(404, "Volume missing");
    if (match[1] === "covers") {
      if (!a.cover) reject(404, "Cover pending");
      return file(res, resolve(dir, "covers", a.id + ".webp"));
    }
    const revisions = all(
      "SELECT id,created FROM revisions WHERE article_id=? ORDER BY id DESC",
      a.id,
    );
    const r = one(
      "SELECT * FROM revisions WHERE article_id=? AND id=?",
      a.id,
      url.searchParams.get("revision") || revisions[0]?.id || 0,
    );
    if (!r) reject(404, "Revision unavailable");
    const content = JSON.parse(r.content),
      related = (content.related || []).flatMap((t: string) =>
        all(
          "SELECT id,title FROM articles WHERE canonical=? AND published=1 AND id!=?",
          norm(t),
          a.id,
        ),
      );
    return json(res, {
      article: a,
      content,
      sources: JSON.parse(r.sources),
      reviewed: JSON.parse(r.metadata).reviewed ?? r.created,
      scope: scopeDecision(r),
      sectionFigures: JSON.parse(r.metadata).sectionFigures ?? [],
      figure: JSON.parse(r.metadata).figure ?? null,
      related,
      revisions,
    });
  }
  reject(404, "Endpoint missing");
}
const server = createServer(
  { requestTimeout: 15000, headersTimeout: 10000, maxHeaderSize: 8192 },
  (req, res) => {
    route(req, res).catch((e) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.statusCode = e instanceof Failure ? e.code : 500;
      json(res, {
        error:
          e instanceof Failure ? e.message : "Request could not be completed",
      });
    });
  },
);
server.listen(port, "127.0.0.1", () =>
  console.log("Encyclopedia listening on 127.0.0.1:" + port),
);
