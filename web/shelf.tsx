import { EditorialProgress } from "./progress";
import React, { useEffect, useRef, useState, type CSSProperties } from "react";
import { date, formatStage, volume, type Article, type Job } from "./api";
const cloth = [
  "#30465a",
  "#663c47",
  "#325a59",
  "#455443",
  "#80643b",
  "#584a64",
  "#434d66",
  "#6e493e",
];
export const binding = (id: number): CSSProperties =>
  ({
    "--cloth": cloth[(id - 1) % cloth.length],
    "--book-height": 238 + ((id * 7) % 19) + "px",
  }) as CSSProperties;
export function Cover({ article: a }: { article: Article }) {
  return (
    <span className="cover" style={binding(a.id)} aria-hidden="true">
      <span className="cover-rule">
        <small>Encyclopedia</small>
        {a.cover ? (
          <img src={"/api/covers/" + a.id} alt="" loading="lazy" />
        ) : (
          <span className="blindstamp">
            <i />
            <i />
            <i />
          </span>
        )}
        <strong>{a.title}</strong>
        <small>Vol. {volume(a.id)}</small>
      </span>
    </span>
  );
}
function List({ items }: { items: Article[] }) {
  return (
    <ol className="catalog">
      {items.map((a) => (
        <li key={a.id}>
          <span className="catalog-num">{volume(a.id)}</span>
          <div>
            {a.published ? (
              <a className="catalog-title" href={"/articles/" + a.id}>
                {a.title}
              </a>
            ) : (
              <span className="catalog-title">{a.title}</span>
            )}
            <small>
              {a.category}
              {!a.published && " · In preparation"}
            </small>
          </div>
          <time>{date(a.created)}</time>
        </li>
      ))}
    </ol>
  );
}
export function Shelf({
  articles,
  total,
  page,
  pages,
  changePage,
  update,
}: {
  update: (id: number) => Promise<void>;
  articles: Article[];
  total: number;
  page: number;
  pages: number;
  changePage: (v: number) => void;
}) {
  const [list, setList] = useState(
      () => localStorage.getItem("library-view") === "list",
    ),
    [selected, setSelected] = useState<number | null>(null);
  const selectedSlot = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!selected) return;
    const t = setTimeout(
      () =>
        selectedSlot.current?.scrollIntoView({
          block: "nearest",
          inline: "nearest",
          behavior: "instant",
        }),
      470,
    );
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelected(null);
    };
    window.addEventListener("keydown", close);
    return () => {
      clearTimeout(t);
      window.removeEventListener("keydown", close);
    };
  }, [selected]);
  const groups = new Map<string, Article[]>();
  for (const a of articles) {
    const month = new Date(a.created).toLocaleDateString(undefined, {
      month: "long",
      year: "numeric",
    });
    groups.set(month, [...(groups.get(month) ?? []), a]);
  }
  return (
    <section className="collection" aria-labelledby="collection-title">
      <div className="collection-head">
        <div>
          <h2 id="collection-title">Your library</h2>
          <span className="count">
            {total} {total === 1 ? "volume" : "volumes"}
          </span>
        </div>
        <div className="view-switch" aria-label="Library view">
          {["Shelf", "List"].map((v, i) => (
            <button
              key={v}
              aria-pressed={list === !!i}
              onClick={() => {
                setList(!!i);
                localStorage.setItem("library-view", v.toLowerCase());
              }}
            >
              {v}
            </button>
          ))}
        </div>
      </div>
      {Array.from(groups, ([month, items]) => (
        <section className="month" key={month}>
          <h3>{month}</h3>
          {list ? (
            <List items={items} />
          ) : (
            Array.from({ length: Math.ceil(items.length / 12) }, (_, i) => {
              const row = items.slice(i * 12, i * 12 + 12),
                current = row.find((a) => a.id === selected);
              return (
                <div key={row[0].id} className="shelf-row">
                  <div
                    className="shelf-scroll"
                    tabIndex={0}
                    aria-label={month + " bookshelf"}
                  >
                    <div className="shelf-rail">
                      {row.map((a) => (
                        <div
                          key={a.id}
                          ref={a.id === selected ? selectedSlot : undefined}
                          className={
                            "slot" + (a.id === selected ? " selected" : "")
                          }
                          style={binding(a.id)}
                        >
                          <button
                            className="book"
                            aria-label={
                              "Volume " +
                              a.id +
                              ", " +
                              a.title +
                              (a.published ? "" : ", in preparation")
                            }
                            aria-expanded={a.id === selected}
                            onClick={() =>
                              setSelected(a.id === selected ? null : a.id)
                            }
                          >
                            <span className="spine" aria-hidden="true">
                              <i />
                              <strong
                                style={
                                  a.title.length > 22
                                    ? { fontSize: "1rem" }
                                    : undefined
                                }
                              >
                                {a.title}
                              </strong>
                              <small>{volume(a.id)}</small>
                            </span>
                            <span className="front">
                              <Cover article={a} />
                            </span>
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                  {current && (
                    <div className="book-note">
                      <div>
                        <small>
                          {current.category} · Vol. {volume(current.id)}
                        </small>
                        <h4>{current.title}</h4>
                        {current.summary && <p>{current.summary}</p>}
                      </div>
                      {current.published ? (
                        <div className="book-actions">
                          <a
                            className="read-link"
                            href={"/articles/" + current.id}
                          >
                            Read article <span aria-hidden="true">→</span>
                          </a>
                          <button onClick={() => void update(current.id)}>
                            Update article
                          </button>
                        </div>
                      ) : (
                        <small>In preparation</small>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </section>
      ))}
      {pages > 1 && (
        <nav className="pager" aria-label="Library pages">
          <button disabled={page <= 1} onClick={() => changePage(page - 1)}>
            ← Previous
          </button>
          <span>
            {page} / {pages}
          </span>
          <button disabled={page >= pages} onClick={() => changePage(page + 1)}>
            Next →
          </button>
        </nav>
      )}
    </section>
  );
}
export function Work({
  jobs,
  focus,
  act,
}: {
  jobs: Job[];
  focus?: number | null;
  act: (path: string, body: unknown) => Promise<void>;
}) {
  const [busy, setBusy] = useState<number | null>(null);
  async function run(j: Job, action: string, body: unknown = {}) {
    setBusy(j.id);
    try {
      await act("/jobs/" + j.id + "/" + action, body);
    } finally {
      setBusy(null);
    }
  }
  const [choice, setChoice] = useState<number | null>(null);
  useEffect(() => setChoice(null), [focus]);
  const selected =
    jobs.find((j) => j.id === choice) ??
    jobs.find((j) => j.id === focus) ??
    jobs.find((j) => j.kind === "article" && j.status === "running") ??
    jobs[0];
  if (!selected) return null;
  const j = selected;
  const failed = ["failed", "uncertain", "held", "blocked"].includes(j.status),
    uncertain = j.uncertain || /outcome unknown/i.test(j.error ?? ""),
    done = ["completed", "complete", "done", "published", "succeeded"].includes(
      j.status,
    );
  return (
    <section className="work" aria-label="Editorial activity">
      {jobs.length > 1 && (
        <label className="job-picker">
          Activity{" "}
          <select
            value={selected.id}
            onChange={(e) => setChoice(Number(e.target.value))}
          >
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.query} · {j.kind === "cover" ? "Cover" : j.stage} ·{" "}
                {j.status}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="job" key={j.id}>
        <div className="job-header">
          <div>
            <small>
              {j.kind === "cover" ? "Cover studio" : "Editorial desk"}
            </small>
            <h3>{j.query}</h3>
          </div>
          <span className="job-state" role="status">
            {j.status === "budget"
              ? "Awaiting budget approval"
              : formatStage(j.status)}
          </span>
        </div>
        <EditorialProgress job={j} />
        {j.budget && (
          <p>
            Estimated usage and outstanding reservations total $
            {j.budget.estimate.toFixed(2)} of ${j.budget.allowance}. The next
            stage needs a larger allowance.
          </p>
        )}
        {j.error && <p>{j.error}</p>}
        {!!j.issues?.length && (
          <details>
            <summary>Reviewer findings</summary>
            <ul>
              {j.issues.map((issue, i) => (
                <li key={i}>{issue}</li>
              ))}
            </ul>
          </details>
        )}
        <div className="actions">
          {j.budget && (
            <button
              disabled={busy === j.id}
              onClick={() =>
                void run(j, "fund", { allowance: j.budget!.allowance })
              }
            >
              Authorize $3 more and continue
            </button>
          )}
          {j.choices?.map((choice) => (
            <button
              key={choice}
              disabled={busy === j.id}
              onClick={() => void run(j, "clarify", { choice })}
            >
              {choice}
            </button>
          ))}
          {done && j.article_id && (
            <a href={"/articles/" + j.article_id}>Open volume →</a>
          )}
          {(failed || j.status === "cancelled") && (
            <button
              disabled={busy === j.id}
              onClick={() => {
                if (
                  uncertain &&
                  !window.confirm(
                    "The provider may already have billed this request. Check API usage before proceeding. Authorize a retry that may incur an additional charge?",
                  )
                )
                  return;
                void run(j, "retry", {
                  confirmAdditionalCharge: !!uncertain,
                });
              }}
            >
              {j.issues?.length ? "Continue editing" : "Retry stage"}
            </button>
          )}
          {["queued", "running", "clarify", "budget"].includes(j.status) && (
            <button
              disabled={busy === j.id}
              onClick={() => void run(j, "cancel")}
            >
              Cancel job
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
