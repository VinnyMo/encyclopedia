import type { Figure, findSectionFigure } from "./figures.ts";
import { budgetFor } from "./budget.ts";
import { writeFileSync, renameSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  all,
  candidates,
  dir,
  enqueue,
  norm,
  now,
  one,
  run,
  setting,
  scopeDecision,
  transaction,
} from "./db.ts";
type Row = Record<string, any>;
export interface Provider {
  findSectionFigure?: typeof findSectionFigure;
  acquireFigure?: (title: string, dir: string) => Promise<Figure | null>;
  perform: (
    stage: string,
    input: any,
    hooks: { sent: (id: string) => void; responseId?: string },
  ) => Promise<{ data: any; usage: any; retryOutputTokens?: number }>;
  reserveCost: (stage: string, input?: any) => number;
  modelFor?: (stage: string) => string;
}
const completed = "completed";
function publishSectionFigure(job: Row, state: Row, figure: Row) {
  const prior = one(
    "SELECT * FROM revisions WHERE article_id=? ORDER BY id DESC LIMIT 1",
    job.article_id,
  )!;
  const metadata = JSON.parse(prior.metadata);
  const decision = scopeDecision(prior);
  if (decision.assessed)
    metadata.review = { ...metadata.review, split: decision.proposal };
  const figures = (metadata.sectionFigures ?? []).filter(
    (f: Row) => f.heading !== state.selection.heading,
  );
  figures.push({ ...figure, heading: state.selection.heading });
  run(
    "INSERT INTO revisions(article_id,created,content,sources,metadata) VALUES(?,?,?,?,?)",
    job.article_id,
    now(),
    prior.content,
    prior.sources,
    JSON.stringify({
      ...metadata,
      reviewed: metadata.reviewed ?? prior.created,
      sectionFigures: figures,
      illustrationJobId: job.id,
    }),
  );
  advance(job, {}, "Illustrated", completed);
}
function advance(job: Row, state: Row, stage: string, status = "queued") {
  run(
    "INSERT INTO stages(job_id,stage,created) VALUES(?,?,?)",
    job.id,
    job.stage,
    now(),
  );
  run(
    "UPDATE jobs SET stage=?,status=?,state=?,error='',updated=? WHERE id=?",
    stage,
    status,
    JSON.stringify(state),
    now(),
    job.id,
  );
}
function attach(job: Row, id: number) {
  run("UPDATE jobs SET article_id=? WHERE id=?", id, job.id);
  run("UPDATE history SET article_id=? WHERE job_id=?", id, job.id);
}
function resolveSubject(job: Row, state: Row, result: Row) {
  if (result.action === "clarify") {
    if (state.choice)
      throw new Error("Topic remains ambiguous after clarification");
    advance(
      job,
      { ...state, choices: result.choices },
      "Identifying topic",
      "clarify",
    );
    return;
  }
  if (state.splitBrief?.role === "companion" && result.action === "create")
    result = { ...result, title: state.splitBrief.companion };
  const key = norm(result.title);
  if (!key) throw new Error("Invalid topic title");
  let article =
    (result.targetId && ["expand", "revisit"].includes(result.action)
      ? one("SELECT * FROM articles WHERE id=?", result.targetId)
      : undefined) ??
    one("SELECT * FROM articles WHERE canonical=?", key) ??
    one(
      "SELECT a.* FROM articles a JOIN aliases x ON x.article_id=a.id WHERE x.term=?",
      key,
    );
  if (!article && ["expand", "revisit"].includes(result.action))
    throw new Error("Selected existing volume could not be resolved.");
  if (!article) {
    const id = Number(
      run(
        "INSERT INTO articles(title,canonical,category,created) VALUES(?,?,?,?)",
        result.title,
        key,
        result.category,
        now(),
      ).lastInsertRowid,
    );
    article = one("SELECT * FROM articles WHERE id=?", id)!;
    run(
      "INSERT INTO catalog(rowid,title,body) VALUES(?,?,'')",
      id,
      article.title,
    );
    enqueue("cover", article.title, id);
  }
  if (
    state.splitBrief?.role === "companion" &&
    state.splitBrief.originId === article.id
  )
    throw new Error(
      "The proposed companion resolves to the original volume. Review the split recommendation.",
    );
  attach(job, article.id);
  if (job.allowance > 3)
    run(
      "UPDATE articles SET allowance=allowance+? WHERE id=?",
      job.allowance - 3,
      article.id,
    );
  if (article.published && result.action === "revisit" && !state.splitBrief) {
    if (!state.choice && !state.selection)
      run("INSERT OR IGNORE INTO aliases VALUES(?,?)", job.term, article.id);
    advance(job, state, "Published", completed);
    return;
  }
  advance(
    job,
    { ...state, title: article.title, category: article.category },
    "Researching",
  );
}
function publish(job: Row, state: Row, figure: Figure | null) {
  if (
    !state.review?.approved ||
    !state.draft ||
    !state.research?.sources?.length
  )
    throw new Error("Editorial approval or source registry missing");
  const { draft, research } = state;
  if (state.splitBrief) {
    const link =
      state.splitBrief.role === "original"
        ? state.splitBrief.companion
        : state.splitBrief.original;
    draft.related = [
      link,
      ...draft.related.filter((t: string) => norm(t) !== norm(link)),
    ].slice(0, 8);
  }
  const stamp = now();
  const latest =
    one("SELECT max(id) rev FROM revisions WHERE article_id=?", job.article_id)
      ?.rev ?? null;
  if (latest !== state.baseRevision) {
    advance(
      job,
      {
        title: state.title,
        category: state.category,
        refresh: state.refresh,
        selection: state.selection,
        splitBrief: state.splitBrief,
        choice: state.choice,
      },
      "Researching",
    );
    return;
  }
  const calls = all(
    "SELECT stage,model,response_id,cost FROM calls WHERE job_id=?",
    job.id,
  );
  run(
    "INSERT INTO revisions(article_id,created,content,sources,metadata) VALUES(?,?,?,?,?)",
    job.article_id,
    stamp,
    JSON.stringify(draft),
    JSON.stringify(research.sources),
    JSON.stringify({
      query: job.query,
      review: state.review,
      figure,
      sectionFigures: (latest
        ? (JSON.parse(
            one("SELECT metadata FROM revisions WHERE id=?", latest)!.metadata,
          ).sectionFigures ?? [])
        : []
      ).filter((f: Row) =>
        draft.sections.some((s: Row) => s.heading === f.heading),
      ),
      annotations: research.annotations ?? [],
      consulted: research.consulted ?? [],
      calls,
      jobId: job.id,
    }),
  );
  run(
    "UPDATE articles SET summary=?,published=1 WHERE id=?",
    draft.summary,
    job.article_id,
  );
  run(
    "UPDATE catalog SET body=? WHERE rowid=?",
    [
      draft.summary,
      ...draft.sections.flatMap((s: Row) =>
        s.paragraphs.map((p: Row) => p.text),
      ),
    ].join("\n"),
    job.article_id,
  );
  for (const term of state.selection || state.choice
    ? [norm(state.title)]
    : [job.term, norm(state.title)])
    run("INSERT OR IGNORE INTO aliases VALUES(?,?)", term, job.article_id);
  let followupId: number | undefined;
  if (state.splitBrief?.role === "companion") {
    const brief = state.splitBrief;
    const id = enqueue("article", brief.original, brief.originId);
    followupId = id;
    run(
      "UPDATE jobs SET stage='Researching',state=? WHERE id=?",
      JSON.stringify({
        title: brief.original,
        splitBrief: { ...brief, role: "original", companion: state.title },
      }),
      id,
    );
  }
  advance(
    job,
    state.splitBrief ? { splitBrief: state.splitBrief, followupId } : {},
    "Published",
    completed,
  );
}
function taskInput(job: Row, state: Row) {
  const article = job.article_id
    ? one("SELECT * FROM articles WHERE id=?", job.article_id)
    : null;
  const prior = article?.published
    ? one(
        "SELECT created,content,sources FROM revisions WHERE article_id=? ORDER BY id DESC LIMIT 1",
        article.id,
      )
    : null;
  const suggested =
    job.stage === "Identifying topic"
      ? [
          ...all(
            "SELECT * FROM articles WHERE instr(' ' || ? || ' ', ' ' || canonical || ' ')>0 ORDER BY length(canonical) DESC LIMIT 12",
            norm(state.choice || job.query),
          ),
          ...(state.selection
            ? all("SELECT * FROM articles WHERE id=?", state.selection.originId)
            : []),
          ...candidates(state.choice || job.query),
          ...all("SELECT * FROM articles ORDER BY id DESC LIMIT 48"),
        ]
      : [];
  return {
    ...state,
    originEdition:
      state.splitBrief?.role === "companion" && job.stage === "Researching"
        ? JSON.parse(
            one(
              "SELECT content FROM revisions WHERE id=?",
              state.splitBrief.edition,
            )!.content,
          )
        : undefined,
    query: job.query,
    choice: state.choice,
    title: article?.title,
    category: article?.category,
    prior: prior
      ? {
          ...JSON.parse(prior.content),
          reviewed: prior.created,
          sources: JSON.parse(prior.sources).map((s: Row) => ({
            url: s.url,
            title: s.title,
          })),
        }
      : null,
    candidates: [
      ...new Map(
        suggested.map((a) => [
          a.id,
          {
            id: a.id,
            title: a.title,
            category: a.category,
            summary: a.summary.slice(0, 400),
            headings: one(
              "SELECT group_concat(json_extract(s.value,'$.heading'), ' | ') AS headings FROM json_each((SELECT content FROM revisions WHERE article_id=? ORDER BY id DESC LIMIT 1), '$.sections') s",
              a.id,
            )?.headings?.slice(0, 350),
          },
        ]),
      ).values(),
    ],
  };
}
function reserve(job: Row, amount: number, model: string) {
  if (!Number.isFinite(amount) || amount <= 0)
    throw new Error("Invalid stage cost reservation");
  const budget = budgetFor(job);
  // A diagnostic has its own explicitly authorized, non-renewable cap.
  const smoke = process.env.SMOKE_LIMIT_USD;
  if (smoke && budget.estimate + amount > setting("SMOKE_LIMIT_USD", 0))
    throw new Error("Smoke test spending limit reached");
  if (budget.estimate + amount > budget.allowance) {
    run(
      "UPDATE jobs SET status='budget',error='',required_usd=?,updated=? WHERE id=? AND status='running'",
      amount,
      now(),
      job.id,
    );
    return 0;
  }
  return Number(
    run(
      "INSERT INTO calls(job_id,stage,model,created,status,reserved,retries) VALUES(?,?,?,?,'open',?,?)",
      job.id,
      job.stage,
      model,
      now(),
      amount,
      job.attempts - 1,
    ).lastInsertRowid,
  );
}
function settle(id: number, usage: Row, elapsed: number) {
  run(
    "UPDATE calls SET status='settled',input=?,output=?,cached=?,searches=?,images=?,cost=?,duration=? WHERE id=?",
    usage.input || 0,
    usage.output || 0,
    usage.cached || 0,
    usage.searches || 0,
    usage.images || 0,
    usage.cost || 0,
    elapsed,
    id,
  );
  const job = one(
    "SELECT j.article_id FROM jobs j JOIN calls c ON c.job_id=j.id WHERE c.id=?",
    id,
  );
  if (job?.article_id) {
    const { estimate, allowance } = budgetFor(job);
    run(
      "UPDATE jobs SET status='queued',updated=? WHERE article_id=? AND status='budget' AND required_usd<=?",
      now(),
      job.article_id,
      allowance - estimate,
    );
  }
}
export function recover() {
  transaction(() => {
    run(
      "UPDATE calls SET status='uncertain' WHERE status='open' AND (response_id IS NULL OR stage='Illustrating')",
    );
    run(
      "UPDATE jobs SET status='failed',error='Provider outcome unknown. Check provider usage before explicitly retrying.' WHERE status='running' AND id IN (SELECT job_id FROM calls WHERE status='uncertain')",
    );
    run("UPDATE jobs SET status='queued' WHERE status='running'");
    run("UPDATE jobs SET status='cancelled' WHERE status='cancelling'");
  });
}
export async function tick(provider: Provider) {
  const job = transaction(() => {
    // Run article revisions in resolution order, with independent cover work.
    const j =
      one(`SELECT j.* FROM jobs j WHERE j.status='queued' AND (j.article_id IS NULL OR j.kind='cover' OR NOT EXISTS
      (SELECT 1 FROM jobs k WHERE k.id!=j.id AND k.article_id=j.article_id AND k.kind IN ('article','figure')
       AND (k.status='running' OR (k.status='queued' AND k.id<j.id)))) ORDER BY j.id LIMIT 1`);
    if (j)
      run("UPDATE jobs SET status='running',updated=? WHERE id=?", now(), j.id);
    return j;
  });
  if (!job) return false;
  let callId = 0;
  let replaying = false;
  let usage: Row | undefined;
  const start = Date.now();
  try {
    const state = JSON.parse(job.state);
    if (job.stage === "Publishing") {
      // Artwork is optional; never hold a DB write lock during network I/O.
      const previous = one(
        "SELECT json_extract(metadata,'$.figure') AS figure FROM revisions WHERE article_id=? ORDER BY id DESC LIMIT 1",
        job.article_id,
      );
      const acquired = await provider
        .acquireFigure?.(state.title, dir)
        .catch(() => null);
      const figure =
        acquired ?? (previous?.figure ? JSON.parse(previous.figure) : null);
      transaction(() => {
        if (
          one("SELECT status FROM jobs WHERE id=?", job.id)?.status ===
          "cancelling"
        ) {
          run(
            "UPDATE jobs SET status='cancelled',updated=? WHERE id=?",
            now(),
            job.id,
          );
          return;
        }
        publish(job, state, figure);
      });
      return true;
    }
    if (
      ["scope", "split-options"].includes(job.kind) &&
      one("SELECT max(id) id FROM revisions WHERE article_id=?", job.article_id)
        ?.id !== state.edition
    )
      throw new Error(
        "This edition has changed. Review the current edition instead.",
      );
    const pending = one(
      "SELECT * FROM calls WHERE job_id=? AND stage=? AND status='open' ORDER BY id DESC LIMIT 1",
      job.id,
      job.stage,
    );
    const input = taskInput(job, state);
    if (job.stage === "Researching" && !Object.hasOwn(state, "baseRevision"))
      state.baseRevision =
        one(
          "SELECT max(id) rev FROM revisions WHERE article_id=?",
          job.article_id,
        )?.rev ?? null;
    if (
      job.kind === "figure" &&
      !input.prior?.sections.some(
        (s: Row) => s.heading === state.selection.heading,
      )
    )
      throw new Error(
        "The selected section has changed. Select a sentence in the current edition.",
      );
    if (job.stage === "Finding a figure") {
      const previous = one(
        "SELECT metadata FROM revisions WHERE article_id=? ORDER BY id DESC LIMIT 1",
        job.article_id,
      );
      const priorFigure = JSON.parse(previous!.metadata).sectionFigures?.find(
        (f: Row) => f.heading === state.selection.heading,
      );
      const figure = await provider.findSectionFigure?.(
        state.selection,
        dir,
        priorFigure?.file,
      );
      transaction(() => {
        if (
          one("SELECT status FROM jobs WHERE id=?", job.id)?.status ===
          "cancelling"
        ) {
          run(
            "UPDATE jobs SET status='cancelled',updated=? WHERE id=?",
            now(),
            job.id,
          );
        } else if (figure) publishSectionFigure(job, state, figure);
        else advance(job, state, "Illustrating");
      });
      return true;
    }
    const replay = job.stage === "Reviewing" && state.replayReviewId;
    replaying = Boolean(replay);
    if (!replay)
      callId =
        pending?.id ??
        transaction(() =>
          reserve(
            job,
            provider.reserveCost(job.stage, input),
            provider.modelFor?.(job.stage) ?? "fixture",
          ),
        );
    if (!callId && !replay) return true;
    const response = await provider.perform(job.stage, input, {
      responseId: replay || pending?.response_id,
      sent: (id) => {
        run("UPDATE calls SET response_id=? WHERE id=?", id, callId);
      },
    });
    usage = response.usage;
    transaction(() => {
      if (!replay) settle(callId, response.usage, Date.now() - start);
      delete state.replayReviewId;
      if (
        one("SELECT status FROM jobs WHERE id=?", job.id)?.status ===
        "cancelling"
      ) {
        run("UPDATE jobs SET status='cancelled' WHERE id=?", job.id);
        return;
      }
      if (response.retryOutputTokens !== undefined) {
        state.tokenLimits = {
          ...state.tokenLimits,
          [job.stage]: response.retryOutputTokens,
        };
        run(
          "UPDATE jobs SET state=?,status='queued',updated=? WHERE id=?",
          JSON.stringify(state),
          now(),
          job.id,
        );
        return;
      }
      const data = response.data;
      switch (job.stage) {
        case "Proposing split titles": {
          const names = data.options.map((o: Row) => norm(o.title));
          if (
            names.length !== 2 ||
            names.includes("") ||
            new Set([...names, norm(input.title)]).size !== 3
          )
            throw new Error(
              "The reviewer did not return two distinct companion titles. Retry to request another pair.",
            );
          advance(
            job,
            { edition: state.edition, options: data.options },
            "Split titles ready",
            completed,
          );
          break;
        }
        case "Assessing scope":
          advance(
            job,
            { edition: state.edition, proposal: data.split },
            "Scope reviewed",
            completed,
          );
          break;
        case "Identifying topic":
          resolveSubject(job, state, data);
          break;
        case "Researching": {
          if (
            !data.sources.length &&
            data.researchHint &&
            !(
              state.breadthPasses &&
              !state.draft &&
              state.research?.sources.length
            )
          ) {
            advance(
              job,
              { ...state, researchHint: data.researchHint },
              "Researching",
            );
            break;
          }
          delete state.researchHint;
          // Retain source numbering so existing draft citations still point to the same URLs.
          const priorSources =
            !state.refresh && !state.research && state.baseRevision
              ? JSON.parse(
                  one(
                    "SELECT sources FROM revisions WHERE id=?",
                    state.baseRevision,
                  )!.sources,
                )
              : [];
          const earlier = state.research;
          const sources = new Map<string, Row>(
            (earlier?.sources ?? priorSources).map((source: Row) => [
              source.url,
              source,
            ]),
          );
          for (const source of data.sources) {
            const previous = (earlier?.sources ?? priorSources).find(
              (s: Row) => s.url === source.url,
            );
            if (!previous?.evidence || !source.evidence) {
              sources.set(source.url, source);
              continue;
            }
            // New leads can add material to a previously used URL. Preserve
            // earlier verified anchors and their attribution.
            const evidence = new Map<string, Row>(
              previous.evidence.map((e: Row) => [e.quote, e]),
            );
            for (const item of source.evidence) evidence.set(item.quote, item);
            sources.set(source.url, {
              ...source,
              evidence: [...evidence.values()].slice(-5),
              annotations: [
                ...(previous.annotations ?? []),
                ...(source.annotations ?? []),
              ],
            });
          }
          const research = {
            ...data,
            scope: earlier?.scope ?? data.scope,
            facets: earlier?.facets?.length
              ? earlier.facets
              : (data.facets ?? []),
            sources: [...sources.values()],
            annotations: [
              ...(earlier?.annotations ?? []),
              ...(data.annotations ?? []),
            ],
            consulted: [
              ...new Set([
                ...(earlier?.consulted ?? []),
                ...(data.consulted ?? []),
              ]),
            ],
          };
          // Budgeted, complementary searches before drafting broad subjects.
          // A scarce or repeatedly inaccessible literature can still progress
          // to writing after two targeted follow-ups.
          if (
            !state.draft &&
            research.scope === "overview" &&
            (state.breadthPasses ?? 0) < 2
          ) {
            const hosts = new Set(
              research.sources
                .map((s: Row) => s.domain?.toLowerCase().replace(/^www\./, ""))
                .filter(Boolean),
            );
            const supportedFacets = new Set(
              research.sources.flatMap((s: Row) =>
                (s.evidence ?? []).map((e: Row) => e.facet),
              ),
            );
            const missing = research.facets.filter(
              (f: string) => !supportedFacets.has(f),
            );
            if (
              research.sources.length < 5 ||
              hosts.size < 3 ||
              missing.length
            ) {
              const researchHint = [
                "Locate new specialist material. Begin with a different publisher and use the prior source list to avoid duplicate pages.",
                missing.length
                  ? "Prioritize these unverified facets: " + missing.join("; ")
                  : "Find worked examples, measurements or historical evidence that explain the topic.",
                state.breadthPasses
                  ? "Try research archives, mission or project results, university collections and accessible original papers."
                  : "Seek authoritative sources from different institutions.",
              ].join(" ");
              advance(
                job,
                {
                  ...state,
                  research,
                  breadthPasses: (state.breadthPasses ?? 0) + 1,
                  researchHint,
                },
                "Researching",
              );
              break;
            }
          }
          advance(
            job,
            { ...state, research },
            state.draft ? "Editing" : "Writing",
          );
          break;
        }
        case "Writing":
        case "Editing":
          if (state.selection?.action === "expand" && input.prior) {
            const heading = state.selection.heading;
            const expanded = data.sections.find(
              (s: Row) => s.heading === heading,
            );
            if (expanded) {
              data.sections = input.prior.sections.map((s: Row) =>
                s.heading === heading ? expanded : s,
              );
              data.summary = input.prior.summary;
              data.summaryCitations = input.prior.summaryCitations;
              data.related = input.prior.related;
            }
          }
          if (state.selection?.action === "reconsider" && input.prior) {
            data.sections = input.prior.sections;
            data.related = input.prior.related;
          }
          advance(job, { ...state, draft: data }, "Reviewing");
          break;
        case "Reviewing": {
          if (
            data.approved &&
            state.selection?.action === "expand" &&
            input.prior
          ) {
            const heading = state.selection.heading;
            const target = state.draft.sections.find(
              (s: Row) => s.heading === heading,
            );
            const original = input.prior.sections.find(
              (s: Row) => s.heading === heading,
            );
            const length = (s: Row | undefined) =>
              s?.paragraphs.reduce(
                (n: number, p: Row) => n + p.text.length,
                0,
              ) ?? 0;
            const previousUrls = new Set(
              input.prior.sources.map((s: Row) => s.url),
            );
            const fresh = (id: number) =>
              !previousUrls.has(state.research.sources[id - 1]?.url);
            if (
              !target ||
              length(target) <= length(original) ||
              !target.paragraphs.some((p: Row) => p.citations.some(fresh))
            ) {
              data.approved = false;
              data.needsResearch = state.research.sources.every((s: Row) =>
                previousUrls.has(s.url),
              );
              data.issues = [
                "Expand the existing section with heading " +
                  heading +
                  " using substantive additional text and at least one newly retrieved, verified source cited there.",
              ];
            }
          }
          // Count sources supporting prose, rather than URLs merely listed
          // in the bibliography. All added claims still undergo a fresh review.
          if (
            data.approved &&
            state.research?.scope === "overview" &&
            state.research.sources.length >= 4
          ) {
            const sourceIds = new Set<number>([
              ...state.draft.summaryCitations,
              ...state.draft.sections.flatMap((s: Row) =>
                s.paragraphs.flatMap((p: Row) => p.citations),
              ),
            ]);
            if (sourceIds.size < 4) {
              data.approved = false;
              data.needsResearch = false;
              data.issues = [
                "The overview relies on fewer than four of the available verified sources. Develop the underrepresented facets with substantive, supported detail from additional relevant sources and cite each beside the claim it supports.",
              ];
            }
          }
          advance(
            job,
            { ...state, review: data, corrections: !data.approved },
            data.approved
              ? "Publishing"
              : data.needsResearch
                ? "Researching"
                : "Editing",
          );
          break;
        }
        case "Illustrating": {
          if (job.kind === "figure") {
            const file =
              createHash("sha256").update(data.webp).digest("hex") + ".webp";
            mkdirSync(resolve(dir, "figures"), {
              recursive: true,
              mode: 0o700,
            });
            const target = resolve(dir, "figures", file),
              temp = target + "." + randomUUID();
            writeFileSync(temp, data.webp, { mode: 0o600 });
            renameSync(temp, target);
            publishSectionFigure(job, state, {
              file,
              caption: state.selection.sentence,
            });
            break;
          }
          const target = resolve(dir, "covers", job.article_id + ".webp"),
            temp = target + "." + randomUUID();
          writeFileSync(temp, data.webp, { mode: 0o600 });
          renameSync(temp, target);
          run("UPDATE articles SET cover=1 WHERE id=?", job.article_id);
          advance(job, {}, "Illustrated", completed);
          break;
        }
        default:
          throw new Error("Invalid stage");
      }
    });
  } catch (e) {
    const error = e as Error & {
      usage?: Row;
      safeToRetry?: boolean;
      definite?: boolean;
    };
    const elapsed = Date.now() - start;
    transaction(() => {
      if (callId) {
        if (usage || error.usage || error.safeToRetry)
          settle(callId, usage || error.usage || {}, elapsed);
        else if (
          !one("SELECT response_id FROM calls WHERE id=?", callId)
            ?.response_id ||
          error.definite ||
          job.stage === "Illustrating"
        )
          run(
            "UPDATE calls SET status='uncertain',duration=? WHERE id=?",
            elapsed,
            callId,
          );
      }
      const ambiguous =
        callId &&
        one("SELECT status FROM calls WHERE id=?", callId)?.status ===
          "uncertain";
      run(
        "UPDATE jobs SET status='cancelled' WHERE id=? AND status='cancelling'",
        job.id,
      );
      const expired =
        replaying &&
        [404, 410].includes((e as { status?: number }).status ?? 0);
      // Release the saved ID after a definitive result or an expired provider record.
      if (expired || (replaying && error.definite))
        run(
          "UPDATE jobs SET state=json_remove(state,'$.replayReviewId') WHERE id=?",
          job.id,
        );
      const message = expired
        ? "The saved provider review is unavailable. Retry to request a fresh review of this draft."
        : replaying && !error.definite
          ? "Could not retrieve the saved review. Retry to retrieve it again."
          : ambiguous
            ? "Provider outcome unknown. Review usage before authorizing a retry."
            : !callId || error.safeToRetry || error.definite || usage
              ? error.message
              : "Retrieval interrupted. Retry to reconcile the saved provider response.";
      run(
        "UPDATE jobs SET status='failed',error=?,updated=? WHERE id=? AND status='running'",
        message.slice(0, 250),
        now(),
        job.id,
      );
    });
  }
  return true;
}
