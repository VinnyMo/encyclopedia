import { recover, tick } from "./queue.ts";
import { setting } from "./db.ts";
import { acquireFigure, findSectionFigure } from "./figures.ts";
import * as editorial from "./provider.ts";
const provider = { ...editorial, acquireFigure, findSectionFigure };
recover();
let stop = false;
process.on("SIGTERM", () => {
  stop = true;
});
process.on("SIGINT", () => {
  stop = true;
});
const concurrency = setting("CONCURRENCY", 2, 1, 4);
async function lane() {
  while (!stop) {
    if (!(await tick(provider)))
      await new Promise((done) => setTimeout(done, 750));
  }
}
await Promise.all(Array.from({ length: concurrency }, lane));
