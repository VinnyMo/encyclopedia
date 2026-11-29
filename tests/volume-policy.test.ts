import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture } from "./fixture.ts";
import type { Provider } from "../server/queue.ts";

test("research, facet expansion and refresh use the same renewable volume budget", async () => {
  const dir = mkdtempSync(join(tmpdir(), "encyclopedia-volume-"));
  process.env.DATA_DIR = dir;
  const { db, search, one, all, transaction, updateArticle } =
    await import("../server/db.ts");
  const { extendBudget, budgetFor } = await import("../server/budget.ts");
  const { tick } = await import("../server/queue.ts");
  let reviews = 0,
    refreshes = 0,
    researchGaps = 0;
  let firstResearch = true;
  const provider: Provider = {
    reserveCost: () => 0.5,
    async perform(stage, input, hooks) {
      const result = await fixture.perform(stage, input, hooks);
      result.usage.cost = 0.5;
      if (stage === "Identifying topic") {
        const facet = input.query === "Mountain ranges on Mars";
        const mars = input.candidates.find((c: any) => c.title === "Mars");
        if (facet) assert.ok(mars);
        result.data = {
          action: facet ? "expand" : "create",
          title: input.query,
          category: "Astronomy",
          targetId: facet ? mars.id : null,
          choices: [],
        };
      }
      if (stage === "Researching" && firstResearch) {
        firstResearch = false;
        return {
          data: { sources: [], researchHint: "Find a readable source" },
          usage: result.usage,
        };
      }
      if (stage === "Researching" && !input.research && !reviews)
        assert.equal(input.researchHint, "Find a readable source");
      if (stage === "Researching" && input.review?.needsResearch) {
        researchGaps++;
        result.data.sources[0].url += "-additional";
      }
      if (stage === "Researching" && input.refresh) {
        assert.ok(input.prior.reviewed);
        refreshes++;
      }
      if (stage === "Reviewing") {
        reviews++;
        result.data = {
          approved: reviews > 4,
          needsResearch: reviews === 2,
          issues: reviews > 4 ? [] : ["More evidence or editing required"],
        };
      }
      return result;
    },
  };
  async function finish() {
    for (let i = 0; i < 100; i++) {
      if (await tick(provider)) continue;
      const paused = one(
        "SELECT * FROM jobs WHERE status='budget' ORDER BY id LIMIT 1",
      );
      if (!paused) return;
      const { allowance, estimate } = budgetFor(paused);
      assert.ok(estimate <= allowance);
      assert.ok(estimate + 0.5 > allowance);
      assert.ok(transaction(() => extendBudget(paused, allowance)));
      assert.equal(
        transaction(() => extendBudget(paused, allowance)),
        false,
      );
      assert.equal(budgetFor(paused).allowance, allowance + 3);
    }
    assert.fail("Queue did not finish");
  }
  try {
    search("Solar System");
    await finish();
    assert.equal(researchGaps, 1);
    assert.equal(reviews, 5);
    const solar = one("SELECT * FROM articles WHERE title='Solar System'")!;
    assert.ok(solar.allowance >= 6);
    assert.equal(solar.published, 1);
    const sources = JSON.parse(
      one("SELECT sources FROM revisions WHERE article_id=?", solar.id)!
        .sources,
    );
    assert.deepEqual(
      sources.map((s: any) => s.url),
      ["https://example.org/fixture", "https://example.org/fixture-additional"],
    );
    search("Mars");
    await finish();
    const mars = one("SELECT * FROM articles WHERE title='Mars'")!;
    search("Mountain ranges on Mars");
    await finish();
    assert.deepEqual(search("Mountain ranges on Mars"), { articleId: mars.id });
    assert.equal(
      one("SELECT count(*) n FROM revisions WHERE article_id=?", mars.id)!.n,
      2,
    );
    const previous = one(
      "SELECT id FROM revisions WHERE article_id=? ORDER BY id DESC LIMIT 1",
      mars.id,
    )!.id;
    const update = transaction(() => updateArticle(mars));
    assert.equal(
      transaction(() => updateArticle(mars)),
      update,
    );
    assert.equal(
      one("SELECT max(id) n FROM revisions WHERE article_id=?", mars.id)!.n,
      previous,
    );
    await finish();
    assert.equal(refreshes, 1);
    assert.equal(
      one("SELECT count(*) n FROM revisions WHERE article_id=?", mars.id)!.n,
      3,
    );
    assert.deepEqual(
      all("SELECT title FROM articles ORDER BY id").map((a) => a.title),
      ["Solar System", "Mars"],
    );
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
