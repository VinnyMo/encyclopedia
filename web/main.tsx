import React, { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/instrument-serif/latin-400.css";
import "@fontsource/instrument-serif/latin-400-italic.css";
import "@fontsource-variable/dm-sans/wght.css";
import "./style.css";
import { api, type Detail, type Library } from "./api";
import { Search } from "./search";
import { Shelf, Work } from "./shelf";
import { Reader, UsageView } from "./reader";

const themeKey = "encyclopedia-theme";
document.documentElement.dataset.theme =
  localStorage.getItem(themeKey) === "light" ? "light" : "dark";
const articleId = location.pathname.match(/^\/articles\/(\d+)\/?$/)?.[1];
const usage = location.pathname === "/usage";
const params = new URLSearchParams(location.search),
  rev = Number(params.get("revision")) || null;
const onLibrary = !articleId && !usage;
const message = (e: unknown) =>
  e instanceof Error ? e.message : "The request could not be completed.";

function Theme() {
  const [light, setLight] = useState(
    document.documentElement.dataset.theme === "light",
  );
  return (
    <button
      className="theme"
      title={light ? "Use dark theme" : "Use light theme"}
      aria-label={light ? "Use dark theme" : "Use light theme"}
      onClick={() => {
        const next = light ? "dark" : "light";
        document.documentElement.dataset.theme = next;
        localStorage.setItem(themeKey, next);
        setLight(!light);
      }}
    >
      <span className="theme-disc" aria-hidden="true" />
    </button>
  );
}
function App() {
  const [auth, setAuth] = useState<boolean | null>(null),
    [err, setErr] = useState(""),
    [busy, setBusy] = useState(false),
    [pw, setPw] = useState("");
  const [data, setData] = useState<Library | null>(null),
    [detail, setDetail] = useState<Detail | null>(null),
    [page, setPage] = useState(1),
    [refresh, setRefresh] = useState(0);
  const [job, setJob] = useState(Number(params.get("job")) || null);
  const [notices, setNotices] = useState<number[]>(() => {
    try {
      const list = JSON.parse(
        localStorage.getItem("editorial-notices") || "[]",
      );
      return Array.isArray(list) ? list.filter(Number.isSafeInteger) : [];
    } catch {
      return [];
    }
  });
  function notice(id: number, remove = false) {
    setNotices((prev) => {
      const next = prev.filter((n) => n !== id);
      if (!remove) next.push(id);
      localStorage.setItem("editorial-notices", JSON.stringify(next));
      return next;
    });
  }
  const reload = useCallback(() => setRefresh((n) => n + 1), []);
  useEffect(() => {
    api<{ authenticated: boolean }>("/session")
      .then((s) => setAuth(s.authenticated))
      .catch((e) => setErr(message(e)));
    const expired = () => {
      setAuth(false);
      setData(null);
      setDetail(null);
    };
    window.addEventListener("session-expired", expired);
    return () => window.removeEventListener("session-expired", expired);
  }, []);
  useEffect(() => {
    if (!auth) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      let nextPoll = 20000;
      try {
        if (onLibrary) {
          const d = await api<Library>(
            "/library?page=" + page + "&job=" + (job ?? 0),
            undefined,
            abort.signal,
          );
          const selected = d.jobs.find((j) => j.id === job);
          if (
            (selected?.kind === "article" ||
              selected?.kind === "figure" ||
              selected?.kind === "scope" ||
              selected?.kind === "split-options") &&
            selected.status === "completed" &&
            selected.article_id
          ) {
            location.replace(
              selected.followupId
                ? "/?job=" + selected.followupId
                : "/articles/" + selected.article_id,
            );
            return;
          }
          if (
            d.jobs.some((j) =>
              ["queued", "running", "cancelling"].includes(j.status),
            )
          )
            nextPoll = 3000;
          setData(d);
        } else if (articleId) {
          const d = await api<Detail>(
            "/articles/" + articleId + (rev ? "?revision=" + rev : ""),
            undefined,
            abort.signal,
          );
          setDetail(d);
          document.title = d.article.title + " · Encyclopedia";
        }
      } catch (e) {
        if (!abort.signal.aborted) setErr(message(e));
      }
      if (onLibrary && !abort.signal.aborted)
        timer = setTimeout(
          () => void load(),
          document.hidden ? 30000 : nextPoll,
        );
    }
    void load();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [auth, page, refresh, job]);
  async function search(query: string) {
    setErr("");
    try {
      const r = await api<{ articleId?: number; jobId?: number }>("/search", {
        query,
      });
      if (r.articleId) {
        location.assign("/articles/" + r.articleId);
        return;
      }
      if (!r.jobId)
        throw new Error("The server returned no volume or editorial job.");
      if (!onLibrary) {
        location.assign("/?job=" + r.jobId);
        return;
      }
      setJob(r.jobId);
      history.replaceState(null, "", "/?job=" + r.jobId);
      reload();
    } catch (e) {
      setErr(message(e));
    }
  }
  async function action(path: string, body: unknown) {
    setErr("");
    try {
      await api(path, body);
      reload();
    } catch (e) {
      setErr(message(e));
    }
  }
  async function requestArticleJob(
    action: "cover" | "update",
    id: number | string | undefined = articleId,
  ) {
    try {
      const r = await api<{ jobId: number }>(
        "/articles/" + id + "/" + action,
        {},
      );
      location.assign("/?job=" + r.jobId);
    } catch (e) {
      setErr(message(e));
    }
  }
  async function login(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      await api("/login", { password: pw });
      const s = await api<{ authenticated: boolean }>("/session");
      setAuth(s.authenticated);
      setPw("");
    } catch (e) {
      setErr(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    try {
      await api("/logout", {});
      localStorage.removeItem("editorial-notices");
      location.replace("/");
    } catch (e) {
      setErr(message(e));
    }
  }
  const jobs = (data?.jobs ?? []).filter(
    (j) =>
      j.status !== "cancelled" &&
      (j.id === job ||
        ![
          "completed",
          "succeeded",
          "done",
          "complete",
          "published",
          "cancelled",
          "canceled",
        ].includes(j.status)),
  );
  const cancelled = (data?.jobs ?? []).filter((j) => j.status === "cancelled");
  const populated = !!(data?.total || jobs.length || cancelled.length);
  const scope = auth && !onLibrary;
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className={"topbar" + (scope ? " full" : "")}>
        {scope ? (
          <a className="brand" href="/">
            Encyclopedia
          </a>
        ) : (
          <span />
        )}
        {auth && !onLibrary && <Search small onSearch={search} />}
        <div className="tools">
          <Theme />
          {auth && (
            <details className="account">
              <summary>Library menu</summary>
              <div>
                <a href="/">Library</a>
                <a href="/usage">API usage</a>
                <button onClick={() => void logout()}>Sign out</button>
              </div>
            </details>
          )}
        </div>
      </header>
      {err && (
        <div role="alert" className="notice">
          {err}
          <button aria-label="Dismiss message" onClick={() => setErr("")}>
            ×
          </button>
        </div>
      )}
      {auth && notices.length > 0 && (
        <aside
          className="task-toasts"
          aria-label="Editorial notifications"
          aria-live="polite"
        >
          {notices.map((id) => (
            <div key={id}>
              <span>Editorial task #{id}</span>
              <a href={"/?job=" + id}>View library progress</a>
              <button
                aria-label={"Dismiss task " + id}
                onClick={() => notice(id, true)}
              >
                ×
              </button>
            </div>
          ))}
        </aside>
      )}
      <div id="main" tabIndex={-1}>
        {auth === null ? (
          <main className="hero">
            <h1>Encyclopedia</h1>
            <p role="status">
              {err ? "Connection unavailable" : "Opening library…"}
            </p>
            {err && (
              <button onClick={() => location.reload()}>Try again</button>
            )}
          </main>
        ) : !auth ? (
          <main className="hero login">
            <h1>Encyclopedia</h1>
            <form onSubmit={login}>
              <label htmlFor="pw">Owner sign in</label>
              <div>
                <input
                  id="pw"
                  autoComplete="current-password"
                  type="password"
                  value={pw}
                  onChange={(e) => setPw(e.target.value)}
                  placeholder="Password"
                  required
                />
                <button type="submit" disabled={busy}>
                  Sign in <span aria-hidden="true">→</span>
                </button>
              </div>
            </form>
          </main>
        ) : usage ? (
          <UsageView />
        ) : articleId ? (
          detail ? (
            <main>
              <Reader
                notify={notice}
                detail={detail}
                revision={rev}
                search={search}
                requestCover={() => requestArticleJob("cover")}
                requestUpdate={() => requestArticleJob("update")}
              />
            </main>
          ) : (
            <main className="loading" role="status">
              {err ? "Volume unavailable." : "Opening volume…"}
            </main>
          )
        ) : (
          <main className={"library" + (populated ? " populated" : "")}>
            <div className="hero">
              <h1>Encyclopedia</h1>
              <Search onSearch={search} />
            </div>
            {!!jobs.length && <Work jobs={jobs} focus={job} act={action} />}
            {!!cancelled.length && (
              <details className="stopped">
                <summary>Cancelled jobs ({cancelled.length})</summary>
                <button
                  onClick={() => void action("/jobs/clear-cancelled", {})}
                >
                  Clear cancelled jobs
                </button>
                <Work jobs={cancelled} act={action} />
              </details>
            )}
            {!!data?.total && (
              <Shelf
                update={(id) => requestArticleJob("update", id)}
                articles={data.articles}
                total={data.total}
                page={page}
                pages={Math.ceil(data.total / (data.pageSize ?? 24))}
                changePage={setPage}
              />
            )}
          </main>
        )}
      </div>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
