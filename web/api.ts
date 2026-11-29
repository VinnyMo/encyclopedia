export type Article = {
  id: number;
  title: string;
  category: string;
  created: string;
  summary: string;
  cover: boolean;
  published: boolean;
};
export type Job = {
  id: number;
  query: string;
  article_id: number | null;
  stage: string;
  status: string;
  error?: string;
  uncertain?: boolean;
  issues?: string[];
  budget?: { allowance: number; estimate: number };
  choices: string[];
  kind: string;
  updated: string;
  followupId?: number;
  typicalMs?: number;
  sources: number;
  hasDraft: boolean;
  broadening?: boolean;
  stages?: { stage: string; count: number }[];
};
export type Library = {
  articles: Article[];
  total: number;
  pageSize?: number;
  jobs: Job[];
};
export type Source = {
  url: string;
  title: string;
  domain: string;
  retrieved: string;
  published?: string;
};
export type Detail = {
  article: Article;
  scope?: {
    assessed: boolean;
    proposal: { title: string; reason: string } | null;
  };
  sectionFigures?: {
    heading: string;
    file: string;
    caption: string;
    kind?: "photograph" | "diagram";
    sourceUrl?: string;
    license?: string;
    licenseUrl?: string;
    attribution?: string;
  }[];
  figure?: import("../server/figures").Figure | null;
  content: {
    summary: string;
    summaryCitations: number[];
    sections: {
      heading: string;
      paragraphs: { text: string; citations: number[] }[];
    }[];
    related: string[];
  };
  sources: Source[];
  revisions: { id: number; created: string }[];
  related: { id: number; title: string }[];
  reviewed: string;
};
export type Usage = {
  rows: {
    stage: string;
    calls: number;
    input: number;
    output: number;
    cached: number;
    searches: number;
    images: number;
    cost: number;
    duration: number;
    retries: number;
  }[];
  reserved: number;
};
let csrf = "";
export async function api<T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch("/api" + path, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    signal,
    headers:
      body === undefined
        ? undefined
        : { "Content-Type": "application/json", "x-csrf-token": csrf },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path != "/login")
      window.dispatchEvent(new Event("session-expired"));
    throw new Error(
      typeof value.error === "string"
        ? value.error
        : "Request failed (" + res.status + ").",
    );
  }
  if (typeof value.csrf === "string") csrf = value.csrf;
  return value;
}
export const date = (value: string) =>
  value
    ? new Date(value).toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "—";
export const volume = (id: number) => String(id).padStart(3, "0");
export const formatStage = (value: string) =>
  ({
    librarian: "Identifying topic",
    identify: "Identifying topic",
    researcher: "Researching",
    research: "Researching",
    author: "Writing",
    write: "Writing",
    reviewer: "Reviewing",
    review: "Reviewing",
    editor: "Editing",
    illustrator: "Illustrating",
    illustrate: "Illustrating",
    publish: "Publishing",
  })[value.toLowerCase()] ??
  value.replaceAll("_", " ").replace(/^./, (v) => v.toUpperCase());
