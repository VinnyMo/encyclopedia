import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import * as cheerio from "cheerio";
import ipaddr from "ipaddr.js";

const maxPageBytes = 2_000_000;

export function publicAddress(value: string) {
  try {
    const ip = ipaddr.process(value);
    return (
      ip.range() === "unicast" &&
      !(ip.kind() === "ipv6" && !/^[23]/i.test(ip.toString()))
    );
  } catch {
    return false;
  }
}

function sourceURL(raw: string) {
  const url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443") ||
    isIP(url.hostname.replace(/^\[|\]$/g, "")) ||
    !url.hostname.includes(".")
  ) {
    throw new Error("Source requires a public HTTPS hostname.");
  }
  return url;
}

async function readPage(url: URL, redirects = 0): Promise<string> {
  const records = await lookup(url.hostname, { all: true });
  if (
    !records.length ||
    records.some((record) => !publicAddress(record.address))
  )
    throw new Error("Unusable source address.");
  const pinned = records.find((record) => record.family === 4) ?? records[0];
  const reply = await new Promise<{ location?: string; body?: string }>(
    (resolve, reject) => {
      const req = request(
        url,
        {
          agent: false,
          family: pinned.family,
          lookup: (_hostname, options, callback) => {
            if (typeof options === "object" && options.all)
              callback(null, [pinned]);
            else callback(null, pinned.address, pinned.family);
          },
          signal: AbortSignal.timeout(9000),
          headers: {
            "user-agent": "Encyclopedia/0.1 (source passage verification)",
            accept: "text/html,text/plain",
            "accept-encoding": "identity",
          },
        },
        (res) => {
          res.on("error", reject);
          if (
            [301, 302, 303, 307, 308].includes(res.statusCode ?? 0) &&
            res.headers.location
          ) {
            resolve({ location: res.headers.location });
            res.destroy();
            return;
          }
          if (
            res.statusCode !== 200 ||
            !/^(text\/html|application\/xhtml\+xml|text\/plain)\b/i.test(
              res.headers["content-type"] ?? "",
            )
          ) {
            reject(new Error("Source text unavailable."));
            res.destroy();
            return;
          }
          let count = 0;
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => {
            count += chunk.length;
            if (count > maxPageBytes) {
              res.destroy(new Error("Source exceeds size limit."));
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () =>
            resolve({ body: Buffer.concat(chunks).toString("utf8") }),
          );
        },
      );
      req.on("error", reject);
      req.end();
    },
  );
  if (reply.location) {
    if (redirects >= 2) throw new Error("Too many redirects.");
    return readPage(
      sourceURL(new URL(reply.location, url).href),
      redirects + 1,
    );
  }
  return reply.body ?? "";
}

export function extractPage(html: string) {
  const $ = cheerio.load(html);
  $(
    "script,style,noscript,svg,template,nav,header,footer,form,[hidden]",
  ).remove();
  const published = $(
    'meta[property="article:published_time"],meta[name="citation_publication_date"],meta[name="DC.date.issued"]',
  )
    .first()
    .attr("content");
  // Keep adjacent publisher paragraphs and list items separated when their
  // markup has no whitespace between closing and opening tags.
  $("p,h1,h2,h3,h4,li,td,th,br").append(" ");
  return {
    text: $("body").text(),
    published:
      published && /^\d{4}[-/]\d{2}[-/]\d{2}/.test(published)
        ? published.slice(0, 10).replaceAll("/", "-")
        : undefined,
  };
}

function normalize(text: string) {
  return text
    .normalize("NFKC")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

type Annotation = {
  type: string;
  url?: string;
  title?: string;
  start_index?: number;
  end_index?: number;
};
type Item = {
  type: string;
  content?: { type: string; text?: string; annotations?: Annotation[] }[];
  action?: { sources?: { url: string }[] };
};
type Evidence = {
  quote: string;
  finding: string;
  facet?: string;
  context?: string;
};
type Source = {
  url: string;
  title: string;
  domain: string;
  retrieved: string;
  published?: string;
  evidence: Evidence[];
  annotations: Annotation[];
};

export class MissingEvidence extends Error {}

export async function groundResearch(
  output: Item[],
  fetchPage = async (raw: string) =>
    extractPage(await readPage(sourceURL(raw))),
) {
  let scope: "focused" | "overview" | undefined;
  let facets: string[] = [];
  const consulted = new Set<string>();
  const candidates = new Map<
    string,
    { source: Source; excerpts: Evidence[] }
  >();
  for (const item of output) {
    if (item.type === "web_search_call")
      for (const s of item.action?.sources ?? []) consulted.add(s.url);
    if (item.type !== "message") continue;
    for (const part of item.content ?? []) {
      if (part.type !== "output_text" || !part.text) continue;
      const text = part.text;
      const header = /^SCOPE\s*\|\s*(overview|focused)\b(.*)$/im.exec(text);
      if (header && !scope) {
        scope = header[1].toLowerCase() === "overview" ? "overview" : "focused";
        facets =
          scope === "overview"
            ? [
                ...new Set(
                  header[2]
                    .split("|")
                    .map((f) => f.trim().slice(0, 120))
                    .filter(Boolean),
                ),
              ].slice(0, 7)
            : [];
      }
      for (const a of part.annotations ?? []) {
        if (
          a.type !== "url_citation" ||
          !a.url ||
          !a.title ||
          !Number.isInteger(a.start_index) ||
          !Number.isInteger(a.end_index)
        )
          continue;
        let url: URL;
        try {
          url = sourceURL(a.url);
        } catch {
          continue;
        }
        // The annotation can span a link marker or the attributed phrase itself.
        // Associate it with one complete evidence row so either shape preserves provenance.
        const start = a.start_index!,
          end = a.end_index!;
        if (
          start < 0 ||
          end < start ||
          start > text.length ||
          end > text.length
        )
          continue;
        const lineStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
        const nextBreak = text.indexOf("\n", start);
        const lineEnd = nextBreak === -1 ? text.length : nextBreak;
        if (end > lineEnd) continue;
        const prefix = text.slice(lineStart, start).trim();
        const pattern =
          /^(?:[-*]\s+)?EVIDENCE(?:\s+(\d+))?\s*\|\s*([^|]+?)\s*\|\s*(.+)$/i;
        const match =
          pattern.exec(prefix) ??
          pattern.exec(text.slice(lineStart, lineEnd).trim());
        if (!match) continue;
        const quote = match[2].trim().replace(/^["“]|["”]$/g, "");
        if (
          quote.length < 16 ||
          quote.length > 205 ||
          quote.split(/\s+/).length > 25
        )
          continue;
        const candidate = candidates.get(url.href) ?? {
          source: {
            url: a.url,
            title: a.title.slice(0, 500),
            domain: url.hostname,
            retrieved: new Date().toISOString(),
            evidence: [],
            annotations: [],
          },
          excerpts: [],
        };
        candidate.source.annotations.push({
          type: a.type,
          url: a.url,
          title: a.title,
          start_index: a.start_index,
          end_index: a.end_index,
        });
        candidate.excerpts.push({
          quote,
          finding: match[3].trim().slice(0, 600),
          facet: facets[Number(match[1]) - 1],
        });
        candidates.set(url.href, candidate);
      }
    }
  }
  const sources: Source[] = [];
  const shortlist = [...candidates.values()].slice(0, 12);
  // Bounded parallelism also limits connections made to any one publisher.
  for (let i = 0; i < shortlist.length; i += 3) {
    const group = await Promise.all(
      shortlist.slice(i, i + 3).map(async ({ source, excerpts }) => {
        try {
          const page = await fetchPage(source.url);
          const pageText = normalize(page.text);
          const folded = pageText.toLowerCase();
          let words = 0;
          for (const excerpt of excerpts) {
            const n = excerpt.quote.split(/\s+/).length;
            const anchor = normalize(excerpt.quote);
            const start = folded.indexOf(anchor.toLowerCase());
            if (
              words + n > 25 ||
              start < 0 ||
              source.evidence.length >= 3 ||
              pageText.slice(start, start + anchor.length).toLowerCase() !==
                anchor.toLowerCase()
            )
              continue;
            // Preserve case in the downloaded evidence (chemical symbols and units
            // are case-sensitive). Retain a small window around the located anchor.
            const left = pageText.slice(Math.max(0, start - 160), start);
            const right = pageText.slice(
              start + anchor.length,
              start + anchor.length + 220,
            );
            const context =
              left.slice(left.length === 160 ? left.indexOf(" ") + 1 : 0) +
              pageText.slice(start, start + anchor.length) +
              right.slice(
                0,
                right.length === 220
                  ? Math.max(0, right.lastIndexOf(" "))
                  : right.length,
              );
            if (!source.evidence.some((e) => e.quote === excerpt.quote)) {
              source.evidence.push({ ...excerpt, context });
              words += n;
            }
          }
          source.published = page.published;
          return source.evidence.length ? source : undefined;
        } catch {
          return undefined;
        }
      }),
    );
    for (const s of group) if (s) sources.push(s);
  }
  if (!sources.length)
    throw new MissingEvidence(
      "No cited excerpt could be matched to a retrievable source page.",
    );
  const brief = sources.map((s, i) => ({
    citation: i + 1,
    evidence: s.evidence,
  }));
  return {
    scope,
    facets,
    sources,
    brief,
    consulted: [...consulted].slice(0, 80),
    annotations: output
      .filter((i) => i.type === "message")
      .flatMap((i) => i.content ?? [])
      .filter((p) => p.type === "output_text")
      .map((p) => ({ text: p.text, annotations: p.annotations })),
  };
}
