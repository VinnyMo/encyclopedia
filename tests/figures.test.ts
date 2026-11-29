import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { acquireFigure, findSectionFigure } from "../server/figures.ts";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "base64",
);
const url =
  "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Fixture.png/960px-Fixture.png";
function example() {
  const topic = {
    ns: 0,
    title: "Fixture",
    pageimage: "Fixture.png",
    thumbnail: { source: url },
    pageprops: {},
  };
  const file = {
    ns: 6,
    title: "File:Fixture.png",
    imagerepository: "local",
    imageinfo: [
      {
        thumburl: url,
        thumbmime: "image/png",
        thumbwidth: 1,
        thumbheight: 1,
        descriptionurl: "https://commons.wikimedia.org/wiki/File:Fixture.png",
        extmetadata: {
          LicenseShortName: { value: "CC BY-SA 4.0" },
          LicenseUrl: {
            value: "https://creativecommons.org/licenses/by-sa/4.0",
          },
          Attribution: { value: "<b>Preferred credit</b>" },
          Artist: { value: "<a>Example artist</a>" },
          Credit: { value: "Own work" },
          ImageDescription: {
            value:
              "A demonstrative library fixture. <p>Credit: contributors</p>",
          },
          Restrictions: { value: "" },
        },
      },
    ],
  };
  return { topic, file, payload: png };
}
async function mock(t: TestContext, fixture = example()) {
  const dir = await mkdtemp(join(tmpdir(), "encyclopedia-figure-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: URL, init: RequestInit) => {
    assert.equal(init.redirect, "error");
    requests.push(input.hostname);
    if (input.hostname === "en.wikipedia.org")
      return Response.json({ query: { pages: [fixture.topic] } });
    if (input.hostname === "commons.wikimedia.org")
      return Response.json({ query: { pages: [fixture.file] } });
    assert.equal(input.href, url);
    return new Response(new Uint8Array(fixture.payload), {
      headers: { "content-type": "image/png" },
    });
  });
  return { dir, requests };
}
test("verified figure stores a content-addressed raster and plain-text attribution", async (t) => {
  const { dir } = await mock(t);
  const figure = await acquireFigure("Fixture", dir);
  assert.ok(figure);
  const filename = createHash("sha256").update(png).digest("hex") + ".png";
  assert.equal(figure.file, filename);
  assert.equal(
    figure.attribution,
    "Preferred credit · Example artist · Credit: contributors",
  );
  assert.equal(figure.caption, "A demonstrative library fixture.");
  assert.equal(figure.width, 1);
  assert.equal(figure.height, 1);
  assert.equal(
    figure.licenseUrl,
    "https://creativecommons.org/licenses/by-sa/4.0/",
  );
  assert.deepEqual(await readFile(join(dir, "figures", filename)), png);
  await acquireFigure("Fixture", dir);
  assert.deepEqual(await readdir(join(dir, "figures")), [filename]);
});
test("missing source or rights metadata and invalid thumbnail bytes omit only the figure", async (t) => {
  for (const [scenario, modify, expected] of [
    [
      "disambiguation",
      (f) => {
        f.topic.pageprops = { disambiguation: "" };
      },
      1,
    ],
    [
      "locally hosted lead",
      (f) => {
        f.topic.thumbnail.source = url.replace("/commons/", "/en/");
      },
      1,
    ],
    [
      "mismatched file",
      (f) => {
        f.file.imageinfo[0].thumburl = url.replace(
          "Fixture.png",
          "Different.png",
        );
      },
      2,
    ],
    [
      "untrusted image host",
      (f) => {
        f.file.imageinfo[0].thumburl = "https://elsewhere.example/picture.png";
      },
      2,
    ],
    [
      "noncommercial license",
      (f) => {
        f.file.imageinfo[0].extmetadata.LicenseShortName.value = "CC BY-NC 4.0";
      },
      2,
    ],
    [
      "unexpected license link",
      (f) => {
        f.file.imageinfo[0].extmetadata.LicenseUrl.value =
          "https://example.org/license";
      },
      2,
    ],
    [
      "extra restrictions",
      (f) => {
        f.file.imageinfo[0].extmetadata.Restrictions.value =
          "personality rights";
      },
      2,
    ],
    [
      "invalid PNG",
      (f) => {
        f.payload = Buffer.from("<svg></svg>");
      },
      3,
    ],
    [
      "invalid dimensions",
      (f) => {
        f.file.imageinfo[0].thumbheight = 2;
      },
      3,
    ],
  ] as [string, (f: ReturnType<typeof example>) => void, number][]) {
    await t.test(scenario, async (c) => {
      const fixture = example();
      modify(fixture);
      const { dir, requests } = await mock(c, fixture);
      assert.equal(await acquireFigure("Fixture", dir), null);
      assert.equal(requests.length, expected);
      assert.deepEqual(await readdir(dir), []);
    });
  }
});
test("optional Wikimedia outage returns no figure", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "encyclopedia-figure-offline-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  t.mock.method(globalThis, "fetch", () => {
    throw new Error("Offline");
  });
  assert.equal(await acquireFigure("Fixture", dir), null);
});

test("passage lookup prefers a reusable photograph, then a diagram, and skips synthetic photographs", async (t) => {
  const fixture = example();
  const dir = await mkdtemp(join(tmpdir(), "passage-figure-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const selection = {
    originTitle: "Mars",
    heading: "Olympus Mons",
    sentence: "The summit of Olympus Mons contains a caldera.",
  };
  const make = (type: string) => {
    const f = structuredClone(fixture.file);
    f.title = "File:Mars Olympus Mons " + type + ".png";
    return f;
  };
  let files = [
    make("diagram"),
    make("photograph"),
    make("AI-generated photograph"),
  ];
  t.mock.method(globalThis, "fetch", async (input: URL) =>
    input.hostname === "commons.wikimedia.org"
      ? Response.json({ query: { pages: files } })
      : new Response(new Uint8Array(png), {
          headers: { "content-type": "image/png" },
        }),
  );
  let figure = await findSectionFigure(selection, dir);
  assert.equal(figure?.kind, "photograph");
  assert.equal(figure?.title, "Mars Olympus Mons photograph");
  files[1].imageinfo[0].extmetadata.Restrictions.value = "unavailable";
  figure = await findSectionFigure(selection, dir);
  assert.equal(figure?.kind, "diagram");
  assert.equal(await findSectionFigure(selection, dir, figure?.file), null);
  files = [make("AI-generated photograph")];
  assert.equal(await findSectionFigure(selection, dir), null);
});
