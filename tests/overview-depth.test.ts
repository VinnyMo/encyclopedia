import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture } from "./fixture.ts";
import { groundResearch, extractPage } from "../server/evidence.ts";
import type { Provider } from "../server/queue.ts";

test("a facet and case-preserving context come from an annotated, matched publisher passage", async () => {
  const prefix =
    "SCOPE | overview | Architecture | Origins | Dynamics | Exploration\nEVIDENCE 3 | gravitational interactions between the planets | Orbital motion changes over time. ";
  const page = extractPage(
    "<p>Dynamics</p><p>Measurements in SI units track gravitational interactions between the planets over time.</p>",
  );
  const result = await groundResearch(
    [
      {
        type: "message",
        content: [
          {
            type: "output_text",
            text: prefix + "[1]",
            annotations: [
              {
                type: "url_citation",
                url: "https://example.org/orbits",
                title: "Evidence fixture",
                start_index: prefix.length,
                end_index: prefix.length + 3,
              },
            ],
          },
        ],
      },
    ],
    async () => page,
  );
  assert.equal(result.scope, "overview");
  assert.equal(result.sources[0].evidence[0].facet, "Dynamics");
  assert.match(
    result.sources[0].evidence[0].context!,
    /Dynamics Measurements in SI units/,
  );
});

test("a broad update of a two-source edition collects missing facets and cites additional verified sources", async () => {
  const dir = mkdtempSync(join(tmpdir(), "encyclopedia-depth-"));
  process.env.DATA_DIR = dir;
  const { search, one, updateArticle, transaction, db } =
    await import("../server/db.ts");
  const { tick } = await import("../server/queue.ts");
  const facets = ["Architecture", "Origins", "Dynamics", "Exploration"];
  const reference = (n: number, facet: string) => ({
    url: "https://host" + n + ".example/source",
    domain: "host" + n + ".example",
    title: "Fixture " + n,
    evidence: [
      { quote: "fixture anchor " + n, finding: "fixture finding " + n, facet },
    ],
  });
  let rounds = 0,
    edits = 0;
  let empty = false;
  const provider: Provider = {
    ...fixture,
    async perform(stage, input, hooks) {
      const result = await fixture.perform(stage, input, hooks);
      if (stage === "Identifying topic")
        return { ...result, data: { ...result.data, title: "Solar System" } };
      if (stage === "Researching") {
        if (!input.refresh)
          return {
            ...result,
            data: {
              scope: "focused",
              sources: [reference(1, facets[0]), reference(2, facets[1])],
            },
          };
        rounds++;
        if (rounds > 1) assert.ok(input.researchHint);
        if (rounds === 2) assert.match(input.researchHint, /Dynamics/);
        if (empty && rounds > 1)
          return {
            ...result,
            data: { sources: [], researchHint: "Unreachable" },
          };
        const sources =
          rounds === 1
            ? [reference(1, facets[0]), reference(2, facets[1])]
            : [
                reference(3, facets[2]),
                reference(4, facets[3]),
                reference(5, facets[3]),
              ];
        return { ...result, data: { scope: "overview", facets, sources } };
      }
      if (stage === "Reviewing")
        return { ...result, data: { approved: true, issues: [] } };
      if (stage === "Editing") {
        edits++;
        assert.match(input.review.issues[0], /four/);
        result.data.sections[0].paragraphs = facets.map((text, i) => ({
          text,
          citations: [i + 1],
        }));
      }
      return result;
    },
  };
  async function finish() {
    for (let i = 0; i < 30; i++) if (!(await tick(provider))) return;
    assert.fail("queue failed to finish");
  }
  try {
    search("Solar System");
    await finish();
    const article = one("SELECT * FROM articles")!;
    transaction(() => updateArticle(article));
    await finish();
    assert.equal(rounds, 2);
    assert.equal(edits, 1);
    const latest = one("SELECT * FROM revisions ORDER BY id DESC LIMIT 1")!;
    assert.equal(JSON.parse(latest.sources).length, 5);
    assert.deepEqual(
      JSON.parse(latest.content).sections[0].paragraphs.flatMap(
        (p: any) => p.citations,
      ),
      [1, 2, 3, 4],
    );
    empty = true;
    rounds = 0;
    transaction(() => updateArticle(article));
    await finish();
    assert.equal(rounds, 3);
    assert.equal(one("SELECT count(*) AS n FROM revisions")!.n, 3);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
