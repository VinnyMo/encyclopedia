import { prose } from "./passages.ts";
import OpenAI from "openai";
import type {
  Response,
  ResponseCreateParamsNonStreaming,
} from "openai/resources/responses/responses";
import { z } from "zod";
import { setTimeout as delay } from "node:timers/promises";
import { groundResearch, MissingEvidence } from "./evidence.ts";
import { boundary, prompts } from "./prompts.ts";

const text = (limit: number) => z.string().trim().min(1).max(limit);
const ids = z.array(z.number().int().positive()).min(1).max(12);
const topic = z.object({
  title: text(160),
  category: text(100),
  action: z.enum(["create", "expand", "revisit", "clarify"]),
  choices: z.array(text(160)).max(4),
});
const content = z.object({
  summary: text(1800),
  summaryCitations: ids,
  sections: z
    .array(
      z.object({
        heading: text(150),
        paragraphs: z
          .array(z.object({ text: text(2400), citations: ids }))
          .min(1)
          .max(12),
      }),
    )
    .min(1)
    .max(12),
  related: z.array(text(160)).max(8),
});
const splitProposal = z
  .object({ title: text(160), reason: text(450) })
  .nullable();
const splitChoices = z.object({
  options: z.array(splitProposal.unwrap()).length(2),
});
const review = z.object({
  split: splitProposal.optional(),
  approved: z.boolean(),
  issues: z.array(text(600)).max(64),
  findings: z
    .array(
      z.object({
        passage: text(20),
        citation: z.number().int().positive(),
        supported: z.boolean(),
        reason: text(350),
      }),
    )
    .max(200),
});
type Content = z.infer<typeof content>;
type Stage = keyof typeof prompts;
type Hooks = {
  sent: (id: string) => void;
  responseId?: string;
  signal?: AbortSignal;
};
type Inputs = {
  selection?: {
    action: string;
    sentence: string;
    heading: string;
    originTitle: string;
  };
  splitBrief?: unknown;
  originEdition?: unknown;
  tokenLimits?: Record<string, number>;
  query?: string;
  title?: string;
  category?: string;
  candidates?: { id: number; title: string }[];
  refresh?: boolean;
  researchHint?: string;
  prior?: unknown;
  research?: any;
  draft?: unknown;
  review?: { issues?: string[] };
  choice?: string;
};
type Usage = {
  input: number;
  output: number;
  cached: number;
  searches: number;
  images: number;
  cost: number;
};
const roles = {
  "Identifying topic": "LIBRARIAN",
  Researching: "RESEARCHER",
  Writing: "AUTHOR",
  Reviewing: "REVIEWER",
  "Assessing scope": "REVIEWER",
  "Proposing split titles": "REVIEWER",
  Editing: "EDITOR",
  Illustrating: "ILLUSTRATOR",
} as const;
const outputLimit = {
  "Identifying topic": 1500,
  Researching: 6500,
  Writing: 7200,
  Reviewing: 7200,
  "Assessing scope": 1000,
  "Proposing split titles": 2000,
  Editing: 7200,
  Illustrating: 0,
};
const maxBytes = 96_000;
const rates = z
  .object({
    input: z.number().nonnegative(),
    cached: z.number().nonnegative(),
    output: z.number().positive(),
  })
  .strict();
const defaults = {
  "gpt-5.4-mini": { input: 0.75, cached: 0.075, output: 4.5 },
  "gpt-image-2.6-sunburst": { input: 5, cached: 1.25, output: 30 },
};
const failBefore = (message: string) =>
  Object.assign(new Error(message), { safeToRetry: true });
function stageName(stage: string): Stage {
  if (!Object.hasOwn(roles, stage))
    throw failBefore("Unknown editorial stage.");
  return stage as Stage;
}
export function modelFor(stage: string) {
  const role = roles[stageName(stage)];
  return (
    process.env["MODEL_" + role] ||
    (role === "ILLUSTRATOR" ? "gpt-image-2.6-sunburst" : "gpt-5.4-mini")
  );
}
function price(stage: Stage) {
  try {
    const custom = JSON.parse(process.env.OPENAI_RATE_CARD_JSON || "{}");
    const card = z.record(z.string(), rates).parse({ ...defaults, ...custom });
    const selected = card[modelFor(stage)];
    if (!selected) throw new Error();
    return selected;
  } catch {
    throw failBefore(
      "Configure a valid OPENAI_RATE_CARD_JSON for the selected model.",
    );
  }
}
function maxWebCalls() {
  const n = Number(process.env.MAX_WEB_CALLS || 5);
  if (!Number.isInteger(n) || n < 1 || n > 12)
    throw failBefore("MAX_WEB_CALLS must be between 1 and 12.");
  return n;
}
function tokenLimit(stage: Stage, input?: Inputs) {
  return input?.tokenLimits?.[stage] ?? outputLimit[stage];
}
export function reserveCost(stage: string, input?: Inputs) {
  const s = stageName(stage),
    rate = price(s);
  if (s === "Illustrating")
    return (
      ((input?.selection ? 6000 : 2048) * rate.input + 4096 * rate.output) / 1e6
    );
  const calls = s === "Researching" ? maxWebCalls() : 0;
  return (
    ((maxBytes + 5000 + calls * 32000) * rate.input +
      tokenLimit(s, input) * rate.output) /
      1e6 +
    calls * 0.01
  );
}
function pairs(data: Content) {
  const result = new Set(data.summaryCitations.map((id) => "summary:" + id));
  data.sections.forEach((section, i) =>
    section.paragraphs.forEach((p, j) =>
      p.citations.forEach((n) => result.add(`${i + 1}.${j + 1}:${n}`)),
    ),
  );
  return result;
}
export function validateContent(value: unknown, sourceCount: number) {
  const article = content.parse(value);
  article.summary = prose(article.summary, article.summaryCitations);
  article.summaryCitations = [...new Set(article.summaryCitations)];
  for (const section of article.sections)
    for (const p of section.paragraphs) {
      p.text = prose(p.text, p.citations);
      p.citations = [...new Set(p.citations)];
    }
  content.parse(article);
  for (const pair of pairs(article))
    if (Number(pair.split(":")[1]) > sourceCount)
      throw new Error("Article cited a source outside its research registry.");
  return article;
}
export function validateReview(value: unknown, draft: Content) {
  const decision = review
    .extend({ needsResearch: z.boolean().optional() })
    .parse(value);
  const expected = pairs(draft);
  const remaining = new Set(expected);
  let allSupported = true;
  for (const finding of decision.findings) {
    if (!remaining.delete(finding.passage + ":" + finding.citation))
      throw new Error("Review contains an unknown or repeated citation check.");
    if (!finding.supported) {
      allSupported = false;
      const correction =
        finding.passage + " [" + finding.citation + "] " + finding.reason;
      if (!decision.issues.includes(correction))
        decision.issues.push(correction);
    }
  }
  if (remaining.size)
    throw new Error("Review omitted required passage and citation checks.");
  decision.approved =
    decision.approved &&
    !decision.needsResearch &&
    allSupported &&
    !decision.issues.length;
  if (!decision.approved && !decision.issues.length)
    throw new Error(
      "Review declined publication without specifying a correction.",
    );
  return decision;
}
function schemaFor(stage: Stage) {
  if (stage === "Proposing split titles") return splitChoices;
  if (stage === "Assessing scope") return z.object({ split: splitProposal });
  if (stage === "Identifying topic")
    return topic.extend({ targetId: z.number().int().positive().nullable() });
  if (stage === "Reviewing")
    return review.extend({ needsResearch: z.boolean(), split: splitProposal });
  return content;
}
function formatFor(stage: Stage, checklist: string[]) {
  // Local validation retains the full limits. Only send the portable strict-schema subset.
  const schema = JSON.parse(
    JSON.stringify(z.toJSONSchema(schemaFor(stage)), (key, val) =>
      [
        "$schema",
        "minimum",
        "maximum",
        "minLength",
        "maxLength",
        "minItems",
        "maxItems",
        "exclusiveMinimum",
      ].includes(key)
        ? undefined
        : val,
    ),
  );
  if (stage === "Reviewing") {
    const verdict = {
      type: "object",
      properties: {
        supported: { type: "boolean" },
        reason: { type: "string" },
      },
      required: ["supported", "reason"],
      additionalProperties: false,
    };
    schema.properties.findings = {
      type: "object",
      properties: Object.fromEntries(
        checklist.map((key) => [key, { $ref: "#/$defs/verdict" }]),
      ),
      required: checklist,
      additionalProperties: false,
    };
    schema.$defs = { verdict };
  }
  return {
    type: "json_schema" as const,
    name: roles[stage].toLowerCase(),
    strict: true,
    schema,
  };
}
function dataFor(stage: Stage, input: Inputs) {
  const subject = {
    query: input.query,
    title: input.title,
    category: input.category,
    clarification: input.choice,
    readerSelection: input.selection,
    splitBrief: input.splitBrief,
    refresh: input.refresh,
    coverage: input.research?.scope
      ? { scope: input.research.scope, facets: input.research.facets }
      : undefined,
  };
  if (stage === "Assessing scope" || stage === "Proposing split titles")
    return { ...subject, edition: input.prior };
  if (stage === "Identifying topic")
    return { ...subject, candidates: input.candidates };
  if (stage === "Researching")
    return {
      ...subject,
      priorEdition: input.prior,
      companionSourceEdition: input.originEdition,
      asOf: new Date().toISOString().slice(0, 10),
      previousEvidence: input.research?.sources?.slice(0, 30).map((s: any) => ({
        url: s.url,
        title: s.title,
        facets: [
          ...new Set(
            (s.evidence ?? []).map((e: any) => e.facet).filter(Boolean),
          ),
        ],
      })),
      researchGaps: [
        ...(input.review?.issues ?? []),
        ...(input.researchHint ? [input.researchHint] : []),
      ],
      draft: input.draft,
    };
  const sources = input.research?.sources?.map((s: any, i: number) => ({
    number: i + 1,
    title: s.title,
    domain: s.domain,
    published: s.published,
    evidence: s.evidence,
  }));
  if (stage === "Writing")
    return { ...subject, priorEdition: input.prior, sources };
  return {
    ...subject,
    sources,
    draft: input.draft,
    review: stage === "Editing" ? input.review : undefined,
  };
}
function usageFor(response: Response, stage: Stage, request: Inputs): Usage {
  const rate = price(stage);
  const input = response.usage?.input_tokens ?? 0,
    cached = response.usage?.input_tokens_details.cached_tokens ?? 0;
  const output = response.usage?.output_tokens ?? 0;
  const searches = response.output.filter(
    (item) => item.type === "web_search_call",
  ).length;
  const cost = response.usage
    ? ((input - cached) * rate.input +
        cached * rate.cached +
        output * rate.output) /
        1e6 +
      searches * 0.01
    : reserveCost(stage, request);
  return { input, cached, output, searches, images: 0, cost };
}
function modelEffort(stage: Stage) {
  const effort = z
    .enum(["none", "low", "medium", "high", "xhigh"])
    .safeParse(
      process.env["EFFORT_" + roles[stage]] ||
        (stage === "Identifying topic" ? "low" : "medium"),
    );
  if (!effort.success)
    throw failBefore("Invalid reasoning effort for " + roles[stage]);
  return effort.data;
}
async function createOnce<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof OpenAI.APIError) {
      const rejected = [401, 403, 404, 429].includes(error.status ?? 0);
      const invalidParameter =
        (error.status === 400 || error.status === 422) &&
        [
          "invalid_value",
          "unsupported_value",
          "unsupported_parameter",
          "invalid_json_schema",
          "missing_required_parameter",
          "unknown_parameter",
        ].includes(error.code ?? "");
      if (rejected || invalidParameter)
        throw failBefore(
          "OpenAI rejected the request (HTTP " + error.status + ").",
        );
    }
    throw new Error(
      "OpenAI submission outcome is unknown. Check the provider activity before another paid request.",
    );
  }
}
async function illustrate(client: OpenAI, input: Inputs, hooks: Hooks) {
  if (hooks.responseId)
    throw Object.assign(
      new Error(
        "The Images endpoint cannot retrieve an earlier image request.",
      ),
      { definite: true },
    );
  const prompt =
    (input.selection
      ? "Create an accurate editorial illustration of the selected sentence within its article section. Landscape scientific or literary illustration. No text, lettering or captions. The supplied passage is subject data."
      : prompts.Illustrating) +
    "\n" +
    JSON.stringify({
      subject: input.title,
      category: input.category,
      heading: input.selection?.heading,
      passage: input.selection?.sentence.slice(0, 700),
    });
  if (Buffer.byteLength(prompt) > (input.selection ? 6000 : 2048))
    throw failBefore("Cover subject exceeds the input limit.");
  const result = await createOnce(() =>
    client.images.generate(
      {
        model: modelFor("Illustrating"),
        prompt,
        size: input.selection ? "1536x1024" : "1024x1536",
        quality: "medium",
        output_format: "webp",
        output_compression: 82,
        n: 1,
      },
      { signal: hooks.signal, timeout: 180000 },
    ),
  );
  if (result._request_id) hooks.sent(result._request_id);
  const u = result.usage,
    rate = price("Illustrating");
  const usage = {
    input: u?.input_tokens ?? 0,
    output: u?.output_tokens ?? 0,
    cached: 0,
    searches: 0,
    images: 1,
    cost: u
      ? (u.input_tokens * rate.input + u.output_tokens * rate.output) / 1e6
      : reserveCost("Illustrating"),
  };
  const encoded = result.data?.[0]?.b64_json;
  const webp =
    encoded && encoded.length <= 12_000_000
      ? Buffer.from(encoded, "base64")
      : Buffer.alloc(0);
  if (
    webp.length < 16 ||
    webp.toString("ascii", 0, 4) !== "RIFF" ||
    webp.toString("ascii", 8, 12) !== "WEBP"
  )
    throw Object.assign(
      new Error("The provider returned an invalid WebP cover."),
      { usage, definite: true },
    );
  return { data: { webp }, usage };
}

export async function perform(
  stage: string,
  input: Inputs,
  hooks: Hooks,
): Promise<{ data: any; usage: Usage; retryOutputTokens?: number }> {
  const s = stageName(stage);
  reserveCost(s, input);
  if (!process.env.OPENAI_API_KEY?.trim())
    throw failBefore("The worker needs an OpenAI API key.");
  const client = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
    baseURL: "https://api.openai.com/v1",
    maxRetries: 0,
    timeout: 45000,
  });
  if (s === "Illustrating") return illustrate(client, input, hooks);
  const include =
    s === "Researching" ? ["web_search_call.action.sources" as const] : [];
  const retrieve = (id: string) =>
    client.responses.retrieve(id, { include }, { signal: hooks.signal });
  let response: Response;
  if (hooks.responseId) response = await retrieve(hooks.responseId);
  else {
    const checklist =
      s === "Reviewing"
        ? [
            ...pairs(
              validateContent(input.draft, input.research.sources.length),
            ),
          ]
        : [];
    if (checklist.length > 200)
      throw failBefore("Draft exceeds the supported citation-review size.");
    const serialized = JSON.stringify({
      ...dataFor(s, input),
      checklist: s === "Reviewing" ? checklist : undefined,
    });
    if (Buffer.byteLength(serialized) > maxBytes)
      throw failBefore(
        "Stage input exceeds the configured editorial envelope.",
      );
    const params: ResponseCreateParamsNonStreaming = {
      model: modelFor(s),
      instructions: boundary + "\n" + prompts[s],
      input: serialized,
      background: true,
      store: true,
      service_tier: "default",
      max_output_tokens: tokenLimit(s, input),
      reasoning: { effort: modelEffort(s) },
    };
    if (s === "Researching")
      Object.assign(params, {
        tools: [{ type: "web_search", search_context_size: "low" }],
        tool_choice: "required",
        max_tool_calls: maxWebCalls(),
        include,
      });
    else params.text = { format: formatFor(s, checklist) };
    response = await createOnce(() =>
      client.responses.create(params, { signal: hooks.signal }),
    );
    hooks.sent(response.id);
  }
  const deadline = Date.now() + 300000;
  while (response.status === "queued" || response.status === "in_progress") {
    if (Date.now() > deadline)
      throw new Error(
        "Provider is still processing. Reconcile the existing response.",
      );
    await delay(1700, undefined, { signal: hooks.signal });
    response = await retrieve(response.id);
  }
  const usage = usageFor(response, s, input);
  if (response.status === "incomplete") {
    const reason = response.incomplete_details?.reason ?? "unspecified";
    if (reason === "max_output_tokens") {
      const previous = response.max_output_tokens ?? tokenLimit(s, input);
      const ceiling = modelFor(s).startsWith("gpt-5.4-mini") ? 128000 : 32000;
      const next = Math.min(ceiling, Math.max(25000, previous * 2));
      if (next > previous)
        return { data: null, usage, retryOutputTokens: next };
    }
    throw Object.assign(
      new Error(
        "OpenAI response incomplete (" +
          reason +
          "). No partial output was accepted.",
      ),
      { usage, definite: true },
    );
  }
  try {
    if (response.status !== "completed")
      throw new Error(
        "OpenAI response ended with status " + response.status + ".",
      );
    let data;
    if (s === "Researching") {
      if (!usage.searches)
        throw new Error(
          "The research response contained no hosted web search.",
        );
      const brief = await groundResearch(
        response.output as Parameters<typeof groundResearch>[0],
      );
      // The exact-topic update path bypasses the librarian. Handle older
      // research responses lacking a scope header as well.
      data = {
        ...brief,
        scope:
          brief.scope ??
          (input.query?.trim().toLowerCase() ===
          input.title?.trim().toLowerCase()
            ? "overview"
            : "focused"),
      };
    } else {
      const result = JSON.parse(response.output_text);
      if (s === "Proposing split titles") data = splitChoices.parse(result);
      else if (s === "Assessing scope")
        data = z.object({ split: splitProposal }).parse(result);
      else if (s === "Identifying topic") {
        data = topic
          .extend({
            targetId: z.number().int().positive().nullable().optional(),
          })
          .parse(result);
        const targetId = data.targetId;
        if (
          targetId != null &&
          (!input.candidates?.some((candidate) => candidate.id === targetId) ||
            !["expand", "revisit"].includes(data.action))
        )
          throw new Error("Librarian selected an invalid existing volume.");
        if (data.action === "clarify" && new Set(data.choices).size < 2)
          throw new Error("A clarification must include distinct choices.");
      } else if (s === "Reviewing") {
        // Earlier in-flight Responses used an array. Both formats go through the same exact coverage gate.
        if (!Array.isArray(result.findings)) {
          const checks = z
            .record(
              z.string(),
              z.object({ supported: z.boolean(), reason: text(350) }),
            )
            .parse(result.findings);
          result.findings = Object.entries(checks).map(([key, verdict]) => {
            const [passage, number] = key.split(":");
            if (key !== passage + ":" + Number(number))
              throw new Error("Invalid review checklist key.");
            return { passage, citation: Number(number), ...verdict };
          });
        }
        data = validateReview(
          result,
          validateContent(input.draft, input.research.sources.length),
        );
      } else data = validateContent(result, input.research.sources.length);
    }
    return { data, usage };
  } catch (error) {
    if (
      s === "Researching" &&
      error instanceof MissingEvidence &&
      usage.cost > 0
    )
      return {
        data: {
          sources: [],
          researchHint:
            "Previous excerpts could not be matched. Try different authoritative, accessible HTML pages and quote their text exactly.",
        },
        usage,
      };
    // SDK messages can include excerpts or complete inputs; expose only our bounded diagnostics.
    const msg =
      error instanceof SyntaxError || error instanceof z.ZodError
        ? "The editorial response failed structured validation."
        : error instanceof Error
          ? error.message
          : "The editorial stage could not be validated.";
    throw Object.assign(new Error(msg), { usage, definite: true });
  }
}
