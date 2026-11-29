import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { load } from "cheerio";

export type Figure = {
  file: string;
  title: string;
  caption: string;
  attribution: string;
  sourceUrl: string;
  license: string;
  licenseUrl: string;
  width: number;
  height: number;
};

type Metadata = Record<string, { value?: string }>;
type Page = {
  ns: number;
  missing?: boolean;
  pageprops?: { disambiguation?: string };
  pageimage?: string;
  thumbnail?: { source?: string };
  title: string;
  index?: number;
  imagerepository?: string;
  imageinfo?: {
    thumburl?: string;
    thumbwidth?: number;
    thumbheight?: number;
    thumbmime?: string;
    mime?: string;
    descriptionurl?: string;
    commonmetadata?: { name: string; value: unknown }[];
    extmetadata?: Metadata;
  }[];
};

function plain(html = "") {
  const $ = load(html, {}, false);
  $("script,style").remove();
  $("br,p,li,div").append(" ");
  return $.root().text().replace(/\s+/g, " ").trim();
}

function thumbnail(raw?: string) {
  if (!raw) return;
  const url = new URL(raw);
  if (
    !["https://upload.wikimedia.org", "https://thumb.wikimedia.org"].includes(
      url.origin,
    ) ||
    url.username ||
    url.password ||
    !url.pathname.startsWith("/wikipedia/commons/thumb/")
  )
    return;
  return url;
}

function licenseFor(meta: Metadata) {
  const name = plain(meta.LicenseShortName?.value);
  const url = meta.LicenseUrl?.value?.replace(/\/$/, "");
  const open = /^CC (BY(?:-SA)?) (1\.0|2\.0|2\.5|3\.0|4\.0)$/.exec(name);
  if (
    open &&
    url ===
      "https://creativecommons.org/licenses/" +
        open[1].toLowerCase() +
        "/" +
        open[2]
  )
    return { license: name, licenseUrl: url + "/" };
  if (
    name === "CC0" &&
    (!url || url === "https://creativecommons.org/publicdomain/zero/1.0")
  )
    return {
      license: name,
      licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
    };
  if (
    name.toLowerCase() === "public domain" &&
    meta.Copyrighted?.value?.toLowerCase() === "false"
  )
    return {
      license: "Public domain",
      licenseUrl: "https://creativecommons.org/publicdomain/mark/1.0/",
    };
}

async function bounded(
  url: URL,
  signal: AbortSignal,
  limit: number,
  mime: string,
) {
  const response = await fetch(url, {
    redirect: "error",
    signal,
    headers: {
      "User-Agent":
        "Encyclopedia/0.1 (https://encyclopedia.vincentmossman.com)",
      Accept: mime,
    },
  });
  if (
    !response.ok ||
    !response.body ||
    response.headers.get("content-type")?.split(";")[0].trim() !== mime ||
    Number(response.headers.get("content-length")) > limit
  ) {
    await response.body?.cancel();
    throw new Error("Unexpected Wikimedia response.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error("Figure response exceeds its size limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

async function queryPages(
  host: string,
  params: Record<string, string>,
  signal: AbortSignal,
) {
  const url = new URL("/w/api.php", "https://" + host);
  url.search = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    ...params,
  }).toString();
  const bytes = await bounded(url, signal, 256_000, "application/json");
  const pages: Page[] | undefined = JSON.parse(bytes.toString("utf8")).query
    ?.pages;
  return pages?.filter((p) => !p.missing) ?? [];
}
async function page(
  host: string,
  params: Record<string, string>,
  signal: AbortSignal,
) {
  const pages = await queryPages(host, params, signal);
  return pages.length === 1 ? pages[0] : undefined;
}

function rasterDimensions(bytes: Buffer, mime: string): number[] {
  if (
    mime === "image/png" &&
    bytes.length >= 45 &&
    bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
    bytes.toString("ascii", 12, 16) === "IHDR" &&
    bytes.toString("ascii", bytes.length - 8, bytes.length - 4) === "IEND"
  )
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  if (
    mime === "image/jpeg" &&
    bytes.length >= 12 &&
    bytes.readUInt16BE(0) === 0xffd8 &&
    bytes.readUInt16BE(bytes.length - 2) === 0xffd9
  ) {
    let i = 2;
    while (i + 8 < bytes.length && bytes[i] === 0xff) {
      while (bytes[i] === 0xff) i++;
      const marker = bytes[i++],
        length = bytes.readUInt16BE(i);
      if (length < 2 || i + length > bytes.length || marker === 0xda) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8)
        return [bytes.readUInt16BE(i + 5), bytes.readUInt16BE(i + 3)];
      i += length;
    }
  }
  return [];
}

const imageInfo = {
  prop: "imageinfo",
  iiprop: "url|mime|thumbmime|size|commonmetadata|extmetadata",
  iilimit: "1",
  iiurlwidth: "960",
  iiextmetadatalanguage: "en",
  iiextmetadatafilter:
    "LicenseShortName|LicenseUrl|Copyrighted|Artist|Credit|Attribution|ImageDescription|Restrictions|Categories",
};
/** Best-effort, single-topic lookup. An optional figure has one shared network deadline. */
export async function acquireFigure(
  title: string,
  dataDir: string,
): Promise<Figure | null> {
  if (!title.trim() || title.length > 180 || /[|#\x00-\x1f]/.test(title))
    return null;
  const signal = AbortSignal.timeout(10_000);
  try {
    const topic = await page(
      "en.wikipedia.org",
      {
        titles: title,
        redirects: "1",
        prop: "pageimages|pageprops",
        ppprop: "disambiguation",
        piprop: "name|thumbnail",
        pilicense: "free",
        pithumbsize: "960",
      },
      signal,
    );
    if (
      topic?.ns !== 0 ||
      topic.pageprops?.disambiguation !== undefined ||
      !topic.pageimage ||
      /[|#\x00-\x1f]/.test(topic.pageimage)
    )
      return null;
    const lead = thumbnail(topic.thumbnail?.source);
    if (!lead) return null;
    const commons = await page(
      "commons.wikimedia.org",
      {
        titles: "File:" + topic.pageimage,
        ...imageInfo,
      },
      signal,
    );
    return commons ? await storeFigure(commons, dataDir, signal, lead) : null;
  } catch {
    return null;
  }
}
async function storeFigure(
  commons: Page,
  dataDir: string,
  signal: AbortSignal,
  lead?: URL,
) {
  try {
    const info = commons?.imageinfo?.[0],
      meta = info?.extmetadata,
      asset = thumbnail(info?.thumburl);
    if (
      commons?.ns !== 6 ||
      commons.imagerepository !== "local" ||
      !info ||
      !meta ||
      !asset ||
      (lead && lead.pathname !== asset.pathname) ||
      plain(meta.Restrictions?.value)
    )
      return null;
    const rights = licenseFor(meta);
    const mime = info.thumbmime ?? info.mime;
    if (!rights || !["image/png", "image/jpeg"].includes(mime ?? ""))
      return null;
    const source = new URL(info.descriptionurl ?? "");
    if (
      source.origin !== "https://commons.wikimedia.org" ||
      source.username ||
      source.password ||
      !source.pathname.startsWith("/wiki/File:")
    )
      return null;
    const description = plain(meta.ImageDescription?.value);
    const embeddedCredit = load(
      meta.ImageDescription?.value ?? "",
      {},
      false,
    )("p")
      .map((_, el) => plain(load(el).root().html() ?? ""))
      .get()
      .filter((line) => /^(?:image )?credits?:\s/i.test(line));
    const names = [
      plain(meta.Attribution?.value),
      plain(meta.Artist?.value),
      plain(meta.Credit?.value),
      ...embeddedCredit,
    ].filter((s) => s && !/^own work$/i.test(s));
    if (
      !names.length ||
      (!plain(meta.Attribution?.value) && !plain(meta.Artist?.value))
    )
      return null;
    const attribution = [...new Set(names)].join(" · ");
    if (attribution.length > 3000) return null;
    const bytes = await bounded(asset, signal, 3_000_000, mime!);
    const [width, height] = rasterDimensions(bytes, mime!);
    if (
      !width ||
      !height ||
      width !== info.thumbwidth ||
      height !== info.thumbheight ||
      width > 1600 ||
      height > 2000
    )
      return null;
    const file =
      createHash("sha256").update(bytes).digest("hex") +
      (mime === "image/png" ? ".png" : ".jpg");
    const directory = join(dataDir, "figures");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = join(directory, "." + randomUUID());
    try {
      await writeFile(temporary, bytes, { mode: 0o600, flag: "wx" });
      await rename(temporary, join(directory, file));
    } finally {
      await rm(temporary, { force: true });
    }
    const label = commons.title
      .replace(/^File:/, "")
      .replace(/_/g, " ")
      .replace(/\.[^.]+$/, "");
    const firstSentence = description.match(/^.{12,260}?[.!?](?=\s|$)/u)?.[0];
    return {
      file,
      title: label,
      caption: firstSentence ?? label,
      attribution,
      sourceUrl: source.href,
      ...rights,
      width,
      height,
    };
  } catch {
    return null;
  }
}

export type PublicFigure = Figure & { kind: "photograph" | "diagram" };
const stopWords = new Set(
  "about above after against also among and are around because been before being between both can central chapter could described does during each effects especially exists first form from general have history how important include into known large major may most near often only other over overview part related section some such system than that the their them then there these they this through under used using very what when where which while with within would".split(
    " ",
  ),
);
function keywords(value: string) {
  return [
    ...new Set(
      (value.toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? []).filter(
        (t) => !stopWords.has(t),
      ),
    ),
  ];
}
function classify(p: Page) {
  const info = p.imageinfo?.[0];
  const meta = info?.extmetadata;
  const description = plain(meta?.ImageDescription?.value);
  const labels = [p.title, description, meta?.Categories?.value]
    .join(" ")
    .replaceAll("_", " ")
    .toLowerCase();
  if (
    /\b(?:ai.generated|artificial intelligence.generated|generative ai|midjourney|stable diffusion|dall.e|artist.s (?:impression|concept)|artist rendering)\b/.test(
      labels,
    )
  )
    return;
  if (
    /\b(?:diagrams?|schematics?|infographics?|graphs?|charts?|cross.sections?|maps?)\b/.test(
      labels,
    )
  )
    return "diagram" as const;
  if (
    /\b(?:illustrations?|paintings?|drawings?|renderings?|simulations?|engravings?)\b/.test(
      labels,
    )
  )
    return;
  if (
    info?.commonmetadata?.some(
      (m) =>
        ["Model", "ExposureTime", "FNumber", "FocalLength"].includes(m.name) &&
        m.value,
    ) ||
    /\b(?:photographs?|photographed|photography|satellite imagery|photomicrographs?)\b/.test(
      labels,
    )
  )
    return "photograph" as const;
}
export async function findSectionFigure(
  selection: { originTitle: string; heading: string; sentence: string },
  dataDir: string,
  previousFile?: string,
): Promise<PublicFigure | null> {
  const signal = AbortSignal.timeout(18000);
  const subject = keywords(selection.originTitle),
    heading = keywords(selection.heading),
    passage = keywords(selection.sentence);
  const focus = passage.filter(
    (w) => !subject.includes(w) && !heading.includes(w),
  );
  const queries = [
    [...subject.slice(0, 2), ...heading.slice(0, 2)],
    [...subject.slice(0, 2), ...focus.slice(0, 2)],
    [...heading.slice(0, 2), ...focus.slice(0, 1)],
  ];
  const searches = await Promise.all(
    [...new Set(queries.map((q) => q.join(" ")).filter(Boolean))].map((q) =>
      queryPages(
        "commons.wikimedia.org",
        {
          generator: "search",
          gsrnamespace: "6",
          gsrlimit: "8",
          gsrsearch: q,
          ...imageInfo,
        },
        signal,
      ).catch(() => []),
    ),
  );
  const ranked = searches
    .flat()
    .flatMap((page) => {
      const kind = classify(page);
      const words = new Set(
        keywords(
          page.title +
            " " +
            plain(page.imageinfo?.[0]?.extmetadata?.ImageDescription?.value),
        ),
      );
      const hits = (keys: string[]) => keys.filter((k) => words.has(k)).length;
      const specific = hits(heading) + hits(focus);
      if (
        !kind ||
        (subject.length && !hits(subject) && hits(passage) < 2) ||
        (!specific && (heading.length || focus.length))
      )
        return [];
      return [
        { page, kind, score: specific * 2 + hits(subject) + hits(passage) },
      ];
    })
    .sort(
      (a, b) =>
        Number(b.kind === "photograph") - Number(a.kind === "photograph") ||
        b.score - a.score,
    );
  const seen = new Set<string>();
  for (const { page, kind } of ranked) {
    if (signal.aborted) break;
    if (seen.has(page.title)) continue;
    seen.add(page.title);
    const figure = await storeFigure(page, dataDir, signal);
    if (figure && figure.file !== previousFile) return { ...figure, kind };
  }
  return null;
}
