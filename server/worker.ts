import { recover, tick } from "./queue.ts";
import { setting } from "./db.ts";
import * as provider from "./provider.ts";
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
