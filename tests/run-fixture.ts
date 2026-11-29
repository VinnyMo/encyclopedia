import { tick, recover } from "../server/queue.ts";
import { fixture } from "./fixture.ts";
recover();
while (await tick(fixture)) {
  /* Drain this isolated fixture database. */
}
