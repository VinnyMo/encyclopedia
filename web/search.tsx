import React, { useEffect, useId, useRef, useState } from "react";
import { api, type Article } from "./api";
export function Search({
  onSearch,
  small = false,
}: {
  onSearch: (query: string) => Promise<void>;
  small?: boolean;
}) {
  const [query, setQuery] = useState(""),
    [items, setItems] = useState<Article[]>([]),
    [active, setActive] = useState(-1),
    [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null),
    list = useId();
  useEffect(() => {
    setItems([]);
    setActive(-1);
    if (!query.trim() || !open) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      api<{ articles: Article[] }>(
        "/suggest?q=" + encodeURIComponent(query),
        undefined,
        abort.signal,
      )
        .then((v) => setItems(v.articles))
        .catch(() => {});
    }, 160);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [query, open]);
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  function select(a: Article) {
    if (a.published !== false) location.assign("/articles/" + a.id);
    else void submit(a.title);
  }
  async function submit(text: string) {
    if (busy || !text.trim()) return;
    setBusy(true);
    setOpen(false);
    try {
      await onSearch(text);
      setQuery("");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      className={"search-wrap" + (small ? " small" : "")}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <form
        className="search"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (open && items[active]) select(items[active]);
          else void submit(query);
        }}
      >
        <span className="magnifier" aria-hidden="true" />
        <input
          ref={input}
          type="text"
          autoComplete="off"
          maxLength={512}
          placeholder={
            small ? "Search the library" : "Search a topic or ask a question"
          }
          aria-label="Search a topic or ask a question"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open && !!items.length}
          aria-controls={list}
          aria-activedescendant={
            open && active >= 0 ? list + "-" + active : undefined
          }
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setOpen(false);
              setActive(-1);
            }
            if (items.length && ["ArrowDown", "ArrowUp"].includes(e.key)) {
              e.preventDefault();
              setOpen(true);
              setActive(
                (n) =>
                  (n + (e.key === "ArrowDown" ? 1 : -1) + items.length) %
                  items.length,
              );
            }
          }}
        />
        <button
          className="search-send"
          type="submit"
          aria-label="Submit search"
          disabled={busy || !query.trim()}
        >
          ↵
        </button>
      </form>
      <ul
        id={list}
        className="suggest"
        role="listbox"
        aria-label="Matching volumes"
        hidden={!open || !items.length}
      >
        {items.map((a, i) => (
          <li
            role="option"
            key={a.id}
            id={list + "-" + i}
            aria-selected={i === active}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => select(a)}
          >
            <span>{a.title}</span>
            <small>Vol. {a.id}</small>
          </li>
        ))}
      </ul>
    </div>
  );
}
