import { SplitOptions } from "./split-options";
import { prose } from "../server/passages";
import { Passage, SentenceMenu, type Selection } from "./passages";
import React, { useEffect, useState } from "react";
import {
  api,
  date,
  formatStage,
  volume,
  type Detail,
  type Source,
  type Usage,
} from "./api";
import { Cover } from "./shelf";
function sourceHref(s: Source | undefined) {
  try {
    const u = new URL(s?.url ?? "");
    return ["https:", "http:"].includes(u.protocol) ? u.href : undefined;
  } catch {
    return undefined;
  }
}
function Cites({ numbers, sources }: { numbers: number[]; sources: Source[] }) {
  return (
    <sup className="cite">
      [
      {[...new Set(numbers)].map((n, i) => (
        <React.Fragment key={n}>
          {i > 0 ? ", " : null}
          <a
            key={n}
            href={sourceHref(sources[n - 1])}
            title={sources[n - 1]?.title}
            aria-label={"Source " + n + ", " + sources[n - 1]?.title}
            target="_blank"
            rel="noreferrer"
          >
            {n}
          </a>
        </React.Fragment>
      ))}
      ]
    </sup>
  );
}
export function Reader({
  detail: d,
  revision,
  requestCover,
  requestUpdate,
  notify,
  search,
}: {
  notify: (id: number) => void;
  detail: Detail;
  revision: number | null;
  requestCover: () => Promise<void>;
  requestUpdate: () => Promise<void>;
  search: (v: string) => Promise<void>;
}) {
  const [create, setCreate] = useState(""),
    [busy, setBusy] = useState(false),
    [copied, setCopied] = useState(""),
    [toc, setToc] = useState(() => window.innerWidth >= 1050);
  const [picked, setPicked] = useState<{
    selection: Selection;
    anchor: HTMLElement;
  } | null>(null);
  const onPick = revision
    ? undefined
    : (selection: Selection, anchor: HTMLElement) =>
        setPicked({ selection, anchor });
  const [confirmSplit, setConfirmSplit] = useState(false),
    [scopeError, setScopeError] = useState("");
  const a = d.article,
    headings = [
      ...d.content.sections.map((s, i) => ({
        id: "section-" + i,
        title: s.heading,
      })),
      { id: "references", title: "References" },
    ];
  const existing = new Set(d.related.map((v) => v.title.toLocaleLowerCase())),
    missing = d.content.related.filter(
      (t) =>
        !existing.has(t.toLocaleLowerCase()) &&
        t.toLowerCase() !== a.title.toLowerCase(),
    );
  const cited = new Set([
    ...d.content.summaryCitations,
    ...d.content.sections.flatMap((section) =>
      section.paragraphs.flatMap((p) => p.citations),
    ),
  ]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(location.href);
      setCopied("Link copied");
    } catch {
      setCopied("Copy the address from your browser");
    }
  }
  return (
    <div className="reader">
      <aside className="toc">
        <button
          aria-controls="contents"
          aria-expanded={toc}
          onClick={() => setToc(!toc)}
        >
          Contents <span aria-hidden="true">{toc ? "−" : "+"}</span>
        </button>
        {toc && (
          <nav id="contents" aria-label="Article contents">
            <a href="#title">Overview</a>
            {headings.map((h) => (
              <a key={h.id} href={"#" + h.id}>
                {h.title}
              </a>
            ))}
          </nav>
        )}
      </aside>
      <article className="manuscript">
        <header>
          <small>
            {a.category} <b> / </b> Volume {volume(a.id)}
          </small>
          <h1 id="title">{a.title}</h1>
          <p className="metadata">
            Created {date(a.created)} · Reviewed {date(d.reviewed)}
          </p>
          <button
            className="update-article"
            disabled={busy}
            title="Research current sources and prepare an updated edition"
            onClick={async () => {
              setBusy(true);
              try {
                await requestUpdate();
              } finally {
                setBusy(false);
              }
            }}
          >
            Update article
          </button>
          {!revision && d.scope && (!d.scope.assessed || d.scope.proposal) && (
            <button
              className="update-article"
              disabled={busy}
              onClick={async () => {
                if (d.scope?.proposal) {
                  setConfirmSplit(true);
                  return;
                }
                setBusy(true);
                try {
                  notify(
                    (
                      await api<{ jobId: number }>(
                        "/articles/" + a.id + "/scope",
                        { revision: d.revisions[0].id },
                      )
                    ).jobId,
                  );
                } catch (e) {
                  setScopeError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {d.scope.proposal ? "Split Topics" : "Review topic scope"}
            </button>
          )}
          {!revision && d.scope?.assessed && !d.scope.proposal && (
            <SplitOptions
              id={a.id}
              revision={d.revisions[0].id}
              notify={notify}
            />
          )}
          {confirmSplit && d.scope?.proposal && (
            <div className="confirm">
              <strong>
                {a.title} and {d.scope.proposal.title}
              </strong>
              <p>{d.scope.proposal.reason}</p>
              <button
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    notify(
                      (
                        await api<{ jobId: number }>(
                          "/articles/" + a.id + "/split",
                          { revision: d.revisions[0].id },
                        )
                      ).jobId,
                    );
                    setConfirmSplit(false);
                  } catch (e) {
                    setScopeError((e as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Prepare companion and revise original
              </button>
              <button onClick={() => setConfirmSplit(false)}>Cancel</button>
            </div>
          )}
          {scopeError && <p role="alert">{scopeError}</p>}
          {revision && (
            <p className="metadata">
              Historical edition ·{" "}
              <a href={"/articles/" + a.id}>Read current edition</a>
            </p>
          )}
        </header>
        <p className="lede">
          <Passage
            text={prose(d.content.summary, d.content.summaryCitations)}
            section={-1}
            paragraph={0}
            onPick={onPick}
          />
          <Cites numbers={d.content.summaryCitations} sources={d.sources} />
        </p>
        {d.figure && (
          <figure className="article-figure">
            <img
              src={"/api/figures/" + d.figure.file}
              alt={d.figure.title}
              width={d.figure.width}
              height={d.figure.height}
              loading="lazy"
            />
            <figcaption>
              {d.figure.caption || d.figure.title}
              <small>
                {d.figure.attribution} ·{" "}
                <a href={d.figure.sourceUrl} target="_blank" rel="noreferrer">
                  Wikimedia Commons
                </a>{" "}
                ·{" "}
                <a href={d.figure.licenseUrl} target="_blank" rel="noreferrer">
                  {d.figure.license}
                </a>
              </small>
            </figcaption>
          </figure>
        )}
        {d.content.sections.map((section, i) => (
          <section key={i} id={"section-" + i}>
            <h2>{section.heading}</h2>
            {section.paragraphs.map((p, j) => (
              <p key={j}>
                <Passage
                  text={prose(p.text, p.citations)}
                  section={i}
                  paragraph={j}
                  onPick={onPick}
                />
                <Cites numbers={p.citations} sources={d.sources} />
              </p>
            ))}
            {d.sectionFigures
              ?.filter((f) => f.heading === section.heading)
              .slice(0, 1)
              .map((f) => (
                <figure className="article-figure" key={f.file}>
                  <img
                    loading="lazy"
                    src={"/api/figures/" + f.file}
                    alt={f.caption}
                  />
                  <figcaption>
                    {f.caption}
                    <small>
                      {f.sourceUrl ? (
                        <>
                          {f.kind === "photograph" ? "Photograph" : "Diagram"} ·{" "}
                          {f.attribution} ·{" "}
                          <a
                            href={f.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Wikimedia Commons
                          </a>{" "}
                          ·{" "}
                          <a
                            href={f.licenseUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {f.license}
                          </a>
                        </>
                      ) : (
                        "AI-generated illustration"
                      )}
                    </small>
                  </figcaption>
                </figure>
              ))}
          </section>
        ))}
        <section className="references" id="references">
          <h2>References</h2>
          <small>
            {cited.size} cited {cited.size === 1 ? "source" : "sources"}
          </small>
          <ol>
            {d.sources.map(
              (s, i) =>
                cited.has(i + 1) && (
                  <li key={i} value={i + 1}>
                    <a href={sourceHref(s)} target="_blank" rel="noreferrer">
                      {s.title}
                    </a>
                    <small>
                      {s.domain} ·{" "}
                      {s.published
                        ? "Published " + date(s.published) + " · "
                        : ""}
                      Retrieved {date(s.retrieved)}
                    </small>
                  </li>
                ),
            )}
          </ol>
        </section>
        {!!(d.related.length || missing.length) && (
          <section className="related">
            <h2>Related volumes</h2>
            <div>
              {d.related.map((v) => (
                <a key={v.id} href={"/articles/" + v.id}>
                  {v.title}
                </a>
              ))}
              {missing.map((t) => (
                <button
                  className="unwritten"
                  key={t}
                  onClick={() => setCreate(t)}
                  aria-label={"Research new topic " + t}
                >
                  {t} <span>+</span>
                </button>
              ))}
            </div>
            {create && (
              <div className="confirm">
                <p>Research “{create}” for your library?</p>
                <div className="actions">
                  <button
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await search(create);
                      } finally {
                        setBusy(false);
                        setCreate("");
                      }
                    }}
                  >
                    Start research
                  </button>
                  <button onClick={() => setCreate("")}>Cancel</button>
                </div>
              </div>
            )}
          </section>
        )}
        <footer className="colophon">
          <p>
            Written and reviewed by AI. The cited sources are available for
            independent reading.
          </p>
          <details>
            <summary>Revision history ({d.revisions.length})</summary>
            <ol>
              {d.revisions.map((r, i) => (
                <li key={r.id}>
                  <a href={"/articles/" + a.id + "?revision=" + r.id}>
                    Edition {d.revisions.length - i}
                  </a>{" "}
                  · {date(r.created)}
                </li>
              ))}
            </ol>
          </details>
        </footer>
      </article>
      {picked && (
        <SentenceMenu
          {...picked}
          close={() => setPicked(null)}
          submit={async (action, question) => {
            const result = await api<{ jobId: number }>(
              "/articles/" + a.id + "/sentence",
              {
                ...picked.selection,
                revision: d.revisions[0].id,
                action,
                question,
              },
            );
            notify(result.jobId);
          }}
        />
      )}
      <aside className="plate">
        <Cover article={a} />
        <div>
          <small>Library copy · {volume(a.id)}</small>

          <button onClick={() => void copy()}>
            {copied || "Copy article link"}
          </button>
          <button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await requestCover();
              } finally {
                setBusy(false);
              }
            }}
          >
            {a.cover ? "Regenerate cover" : "Generate cover"}
          </button>
        </div>
      </aside>
    </div>
  );
}
export function UsageView() {
  const [data, setData] = useState<Usage | null>(null),
    [err, setErr] = useState("");
  useEffect(() => {
    api<Usage>("/usage")
      .then(setData)
      .catch((e) => setErr(e.message));
  }, []);
  return (
    <main className="usage">
      <h1>API usage</h1>
      {err && <p role="alert">{err}</p>}
      {data ? (
        <>
          <div className="usage-total">
            <div>
              <small>Total estimated cost</small>
              <strong>
                {money(data.rows.reduce((s, r) => s + r.cost, 0))}
              </strong>
            </div>
            <div>
              <small>Budget reserved</small>
              <strong>{money(data.reserved)}</strong>
            </div>
          </div>
          {data.rows.length ? (
            <div
              className="table-scroll"
              tabIndex={0}
              aria-label="API usage by stage"
            >
              <table>
                <caption>Usage by editorial stage</caption>
                <thead>
                  <tr>
                    {[
                      "Stage",
                      "Calls",
                      "Input tokens",
                      "Cached tokens",
                      "Output tokens",
                      "Web searches",
                      "Images",
                      "Retries",
                      "Duration (s)",
                      "Est. USD",
                    ].map((h) => (
                      <th key={h} scope="col">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((row) => (
                    <tr key={row.stage}>
                      <th scope="row">{formatStage(row.stage)}</th>
                      {[
                        row.calls,
                        row.input,
                        row.cached,
                        row.output,
                        row.searches,
                        row.images,
                        row.retries,
                        Math.round(row.duration / 1000),
                        money(row.cost),
                      ].map((v, i) => (
                        <td key={i}>{v}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>No API usage recorded.</p>
          )}
        </>
      ) : (
        !err && <p role="status">Loading usage…</p>
      )}
    </main>
  );
}
const money = (n: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(n);
