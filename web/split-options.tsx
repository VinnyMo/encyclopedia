import React, { useEffect, useState, useRef } from "react";
import { api } from "./api";
import { Bubble } from "./passages";

type Result = {
  jobId: number;
  status: string;
  options: { title: string; reason: string }[];
  error?: string;
};
export function SplitOptions({
  id,
  revision,
  notify,
}: {
  id: number;
  revision: number;
  notify: (id: number) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [result, setResult] = useState<Result | null>(null),
    [selected, setSelected] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const path = "/articles/" + id + "/split-options";
  useEffect(() => {
    if (!anchor) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load(start: boolean) {
      try {
        const data = await api<Result>(
          path + (start ? "" : "?revision=" + revision),
          start ? { revision } : undefined,
          abort.signal,
        );
        if (abort.signal.aborted) return;
        setResult(data);
        if (["queued", "running"].includes(data.status)) {
          if (start) notifyRef.current(data.jobId);
          timer = setTimeout(() => void load(false), 1500);
        }
      } catch (e) {
        if (!abort.signal.aborted) setError((e as Error).message);
      }
    }
    void load(true);
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [anchor, path, revision]);
  return (
    <>
      <small>
        Scope reviewed ·{" "}
        <button
          className="scope-verdict"
          aria-haspopup="dialog"
          onClick={(e) => {
            setSelected("");
            setError("");
            setResult(null);
            setAnchor(e.currentTarget);
          }}
        >
          Keep as one volume
        </button>
      </small>
      {anchor && (
        <Bubble
          label="Choose a companion volume"
          anchor={anchor}
          close={() => setAnchor(null)}
        >
          <div className="split-heading">
            <strong>Choose a companion volume</strong>
            <button
              aria-label="Close split options"
              onClick={() => setAnchor(null)}
            >
              ×
            </button>
          </div>
          {(!result || ["queued", "running"].includes(result.status)) &&
            !error && <p role="status">Finding two possible titles…</p>}
          {result &&
            !["queued", "running", "completed"].includes(result.status) && (
              <p>
                {result.error || "Task " + result.status}.{" "}
                <a href={"/?job=" + result.jobId}>View task</a>
              </p>
            )}
          {result?.options.length === 2 && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                try {
                  const job = await api<{ jobId: number }>(
                    "/articles/" + id + "/split",
                    { revision, title: selected },
                  );
                  notify(job.jobId);
                  setAnchor(null);
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <fieldset className="split-choices">
                <legend className="sr-only">Companion title</legend>
                {result.options.map((o) => (
                  <label key={o.title}>
                    <input
                      type="radio"
                      name="companion"
                      value={o.title}
                      checked={selected === o.title}
                      onChange={() => setSelected(o.title)}
                    />
                    <span>
                      <strong>{o.title}</strong>
                      <br />
                      {o.reason}
                    </span>
                  </label>
                ))}
                <button disabled={busy || !selected}>Split topics</button>
              </fieldset>
            </form>
          )}
          {error && <p role="alert">{error}</p>}
        </Bubble>
      )}
    </>
  );
}
