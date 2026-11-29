import assert from "node:assert/strict";
import { test } from "node:test";
import {
  groundResearch,
  extractPage,
  publicAddress,
} from "../server/evidence.ts";
import {
  validateContent,
  validateReview,
  reserveCost,
} from "../server/provider.ts";

const quote = "a fabricated sentence for an automated fixture";
function annotated(url: string, excerpt = quote) {
  const prefix =
    "EVIDENCE | " +
    excerpt +
    " | The fictional source contains this sentence. ";
  const text = prefix + "[source]";
  return {
    type: "message",
    content: [
      {
        type: "output_text",
        text,
        annotations: [
          {
            type: "url_citation",
            url,
            title: "Demonstration fixture",
            start_index: prefix.length,
            end_index: text.length,
          },
        ],
      },
    ],
  };
}
const article = {
  summary: "Fixture summary.",
  summaryCitations: [1],
  sections: [
    {
      heading: "Section",
      paragraphs: [{ text: "Fixture paragraph.", citations: [1] }],
    },
  ],
  related: [],
};
test("source registry requires exact excerpts in cited publisher content", async () => {
  const url = "https://example.org/demo";
  const sources = await groundResearch(
    [
      { type: "web_search_call", action: { sources: [{ url }] } },
      annotated(url),
      annotated(
        "https://example.org/wrong",
        "this quote does not appear anywhere",
      ),
    ],
    async () =>
      extractPage(
        '<meta property="article:published_time" content="2025-10-02"><p>' +
          quote +
          "</p>",
      ),
  );
  assert.equal(sources.sources.length, 1);
  assert.equal(sources.sources[0].evidence[0].quote, quote);
  assert.deepEqual(sources.consulted, [url]);
  assert.equal(sources.sources[0].published, "2025-10-02");
  assert.equal(sources.annotations.length, 2);
});
test("unannotated or mismatched claims cannot enter the registry", async () => {
  const html =
    "<script>" +
    quote +
    "</script><body>Public page with unrelated content.</body>";
  await assert.rejects(
    groundResearch([annotated("https://example.org")], async () =>
      extractPage(html),
    ),
    /No cited excerpt/,
  );
  await assert.rejects(
    groundResearch([
      {
        type: "message",
        content: [{ type: "output_text", text: "https://example.org" }],
      },
    ]),
    /No cited excerpt/,
  );
});
test("only public routable addresses are eligible for source verification", () => {
  for (const ip of [
    "127.0.0.1",
    "10.1.2.3",
    "192.168.0.1",
    "169.254.169.254",
    "::ffff:127.0.0.1",
    "::1",
    "fe80::1",
    "ff02::1",
    "2001:db8::1",
    "0.0.0.0",
  ])
    assert.equal(publicAddress(ip), false, ip);
  assert.equal(publicAddress("1.1.1.1"), true);
});
test("all passage citations must exist and the review must assess each one", () => {
  assert.throws(
    () => validateContent({ ...article, summaryCitations: [2] }, 1),
    /registry/,
  );
  assert.throws(
    () => validateReview({ approved: true, issues: [], findings: [] }, article),
    /omitted/,
  );
  const findings = ["summary", "1.1"].map((passage) => ({
    passage,
    citation: 1,
    supported: true,
    reason: "Matches fixture passage.",
  }));
  assert.equal(
    validateReview({ approved: true, issues: [], findings }, article).approved,
    true,
  );
  findings[1].supported = false;
  const held = validateReview(
    { approved: true, issues: [], findings },
    article,
  );
  assert.equal(held.approved, false);
  assert.match(held.issues[0], /1.1/);
});
test("unknown pricing blocks new work before submission", () => {
  const old = process.env.MODEL_LIBRARIAN;
  try {
    process.env.MODEL_LIBRARIAN = "fictional-unpriced-model";
    assert.throws(() => reserveCost("Identifying topic"), /RATE_CARD/);
  } finally {
    if (old) process.env.MODEL_LIBRARIAN = old;
    else delete process.env.MODEL_LIBRARIAN;
  }
});

test("Responses SDK checkpoints the created ID, and reconciliation sends only a GET", async (t) => {
  const { perform } = await import("../server/provider.ts");
  const original = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "fixture-never-sent";
  try {
    const methods: string[] = [];
    let payload: any;
    t.mock.method(
      globalThis,
      "fetch",
      async (url: URL | string, options: RequestInit) => {
        assert.match(String(url), /^https:\/\/api\.openai\.com\/v1\/responses/);
        methods.push(options.method!);
        if (options.body) payload = JSON.parse(String(options.body));
        return Response.json({
          id: "resp_fixture",
          object: "response",
          created_at: 1,
          status: "completed",
          model: "gpt-5.4-mini",
          output: [
            {
              id: "msg_fixture",
              type: "message",
              role: "assistant",
              status: "completed",
              content: [
                {
                  type: "output_text",
                  annotations: [],
                  text: JSON.stringify({
                    title: "Fixture",
                    category: "Demo",
                    action: "create",
                    choices: [],
                  }),
                },
              ],
            },
          ],
          usage: {
            input_tokens: 1200,
            input_tokens_details: { cached_tokens: 800 },
            output_tokens: 400,
            output_tokens_details: { reasoning_tokens: 300 },
            total_tokens: 1600,
          },
        });
      },
    );
    const ids: string[] = [];
    const first = await perform(
      "Identifying topic",
      { query: "fixture" },
      { sent: (id) => ids.push(id) },
    );
    assert.equal(payload.background, true);
    assert.equal(payload.text.format.strict, true);
    assert.deepEqual(ids, ["resp_fixture"]);
    assert.equal(first.data.title, "Fixture");
    assert.equal(first.usage.cached, 800);
    const restored = await perform(
      "Identifying topic",
      { query: "fixture" },
      { responseId: ids[0], sent: () => assert.fail("Repeated create") },
    );
    assert.deepEqual(restored, first);
    assert.deepEqual(methods, ["POST", "GET"]);
  } finally {
    if (original) process.env.OPENAI_API_KEY = original;
    else delete process.env.OPENAI_API_KEY;
  }
});

test("Images SDK requests one compressed WebP and records the provider request identifier", async (t) => {
  const { perform } = await import("../server/provider.ts");
  const original = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "fixture-never-sent";
  try {
    const bytes = Buffer.from(
      "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
      "base64",
    );
    t.mock.method(
      globalThis,
      "fetch",
      async (_url: URL | string, options: RequestInit) => {
        const body = JSON.parse(String(options.body));
        assert.deepEqual(
          [body.n, body.output_format, body.output_compression],
          [1, "webp", 82],
        );
        return Response.json(
          {
            created: 1,
            data: [{ b64_json: bytes.toString("base64") }],
            usage: {
              input_tokens: 200,
              output_tokens: 1500,
              input_tokens_details: { text_tokens: 200, image_tokens: 0 },
              total_tokens: 1700,
            },
          },
          { headers: { "x-request-id": "req_fixture" } },
        );
      },
    );
    const ids: string[] = [];
    const image = await perform(
      "Illustrating",
      { title: "Fixture", category: "Demo" },
      { sent: (id) => ids.push(id) },
    );
    assert.deepEqual(image.data.webp, bytes);
    assert.equal(image.usage.images, 1);
    assert.deepEqual(ids, ["req_fixture"]);
  } finally {
    if (original) process.env.OPENAI_API_KEY = original;
    else delete process.env.OPENAI_API_KEY;
  }
});
