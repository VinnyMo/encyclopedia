import test from "node:test";
import assert from "node:assert/strict";
import { prose, sentences } from "../server/passages.ts";
import { validateContent } from "../server/provider.ts";
test("citation clusters in stored and newly authored passages render once", () => {
  const text =
    "Orbits are elliptical. The Sun is a star. [1,5,7,8,10][1][5][7][8][10].";
  const citations = [1, 5, 7, 8, 10];
  assert.deepEqual(
    sentences(prose(text, citations)).map((s) => s.trim()),
    ["Orbits are elliptical.", "The Sun is a star."],
  );
  assert.equal(prose("The interval is [0,1].", [1]), "The interval is [0,1].");
  const draft = validateContent(
    {
      summary: text,
      summaryCitations: [...citations, 1],
      sections: [
        {
          heading: "Stars",
          paragraphs: [{ text: "The Sun is a star [1].", citations: [1, 1] }],
        },
      ],
      related: [],
    },
    10,
  );
  assert.deepEqual(draft.summaryCitations, citations);
  assert.deepEqual(draft.sections[0].paragraphs, [
    { text: "The Sun is a star.", citations: [1] },
  ]);
});
