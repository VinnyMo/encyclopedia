import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { tick, recover } from "../server/queue.ts";
import { fixture } from "./fixture.ts";
recover();
const provider = {
  ...fixture,
  async acquireFigure(_title: string, dir: string) {
    const bytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jH9sAAAAASUVORK5CYII=",
      "base64",
    );
    const file = createHash("sha256").update(bytes).digest("hex") + ".png";
    mkdirSync(join(dir, "figures"), { recursive: true });
    writeFileSync(join(dir, "figures", file), bytes);
    return {
      file,
      title: "Fixture plate",
      caption: "Demonstration figure",
      attribution: "Fixture creator",
      sourceUrl: "https://commons.wikimedia.org/wiki/File:Fixture.png",
      license: "CC0",
      licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
      width: 1,
      height: 1,
    };
  },
};
while (await tick(provider)) {
  /* Drain this isolated fixture database. */
}
