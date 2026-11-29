import React, { useState, useRef, useEffect, useLayoutEffect } from "react";
import { sentences } from "../server/passages";
export type Selection = {
  section: number;
  paragraph: number;
  index: number;
  sentence: string;
};
export function Passage({
  text,
  section,
  paragraph,
  onPick,
}: {
  text: string;
  section: number;
  paragraph: number;
  onPick?: (s: Selection, anchor: HTMLElement) => void;
}) {
  const [ready, setReady] = useState(-1);
  const pointer = useRef("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function reset() {
    clearTimeout(timer.current);
    setReady(-1);
  }
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!onPick) return <>{text}</>;
  return (
    <>
      {sentences(text).map((part, index) => {
        const pick = (el: HTMLElement) =>
          onPick({ section, paragraph, index, sentence: part.trim() }, el);
        return (
          <React.Fragment key={index}>
            <span
              role="button"
              tabIndex={0}
              aria-haspopup="dialog"
              className={"sentence" + (ready === index ? " armed" : "")}
              onPointerEnter={(e) => {
                reset();
                if (e.pointerType === "mouse")
                  timer.current = setTimeout(() => setReady(index), 2000);
              }}
              onPointerDown={(e) => {
                pointer.current = e.pointerType;
              }}
              onPointerLeave={reset}
              onBlur={reset}
              onClick={(e) => {
                if (
                  ready === index ||
                  e.detail === 0 ||
                  pointer.current === "touch" ||
                  pointer.current === "pen"
                )
                  pick(e.currentTarget);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  pick(e.currentTarget);
                }
              }}
            >
              {part.trimEnd()}
            </span>
            {part.slice(part.trimEnd().length)}
          </React.Fragment>
        );
      })}
    </>
  );
}
export function SentenceMenu({
  selection,
  anchor,
  close,
  submit,
}: {
  selection: Selection;
  anchor: HTMLElement;
  close: () => void;
  submit: (action: string, question: string) => Promise<void>;
}) {
  const [question, setQuestion] = useState(""),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState("");
  async function start(action: string) {
    if (busy) return;
    setBusy(true);
    try {
      await submit(action, question);
      close();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Bubble anchor={anchor} close={close} label="Sentence actions">
      <div className="actions">
        {(selection.section === -1
          ? ["Reconsider"]
          : ["Expand", "Visualize"]
        ).map((a) => (
          <button
            key={a}
            disabled={busy}
            onClick={() => void start(a.toLowerCase())}
          >
            {a}
          </button>
        ))}
        <button aria-label="Close sentence actions" onClick={close}>
          ×
        </button>
      </div>
      {selection.section !== -1 && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void start("ask");
          }}
        >
          <input
            aria-label="Question about this sentence"
            placeholder="Ask about this sentence…"
            maxLength={512}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <button disabled={busy || !question.trim()}>Ask</button>
        </form>
      )}
      {err && <p role="alert">{err}</p>}
    </Bubble>
  );
}

export function Bubble({
  anchor,
  close,
  label,
  children,
}: {
  anchor: HTMLElement;
  close: () => void;
  label: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    function place() {
      const rect = anchor.getBoundingClientRect();
      dialog.style.left =
        Math.max(8, Math.min(innerWidth - dialog.offsetWidth - 8, rect.left)) +
        "px";
      dialog.style.top =
        Math.max(
          8,
          Math.min(innerHeight - dialog.offsetHeight - 8, rect.bottom + 10),
        ) + "px";
    }
    place();
    const resize = new ResizeObserver(place);
    resize.observe(dialog);
    window.addEventListener("resize", place);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", place);
      dialog.close();
      anchor.focus({ preventScroll: true });
    };
  }, [anchor]);
  return (
    <dialog
      ref={ref}
      className="sentence-menu"
      aria-label={label}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) {
          const r = ref.current.getBoundingClientRect();
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            close();
        }
      }}
    >
      {children}
    </dialog>
  );
}
