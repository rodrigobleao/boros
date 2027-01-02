import { AccessFileSchema } from "@boros/api";
import type { WorkStore } from "@boros/application";
import { handClock, MemoryStore, TEST_POLICY, testApplication } from "@boros/application/testing";
import { MS_PER_MINUTE } from "@boros/kernel";
import { DAILY_READING_LOOK_EVERY_MS } from "../service/daily-readings.ts";
import { WATCHING_EVERY_MS } from "../service/log-watch.ts";
import { serve } from "../service/serve.ts";
import { PROCESS_ENDING } from "../service/watch.ts";
import { READING_EVERY_MS } from "../shared/readings.ts";

/** The shortest limit there is, so that a minute of the hand clock is past it. */
const LONGEST_PASS_MINUTES = 1;

/** How often the watch looks, and the hand clock moves a minute on: the process ends soon after it is stuck. */
const LOOK_EVERY_MS = 10;

const TRANSACTIONS_BEFORE_THE_DOOR_OPENS = 4;

const memory = new MemoryStore();
const stuck = Promise.withResolvers<void>();
let asked = 0;
const store: WorkStore = {
  close: () => memory.close(),
  transaction: (work) => {
    asked += 1;
    if (asked <= TRANSACTIONS_BEFORE_THE_DOOR_OPENS) return memory.transaction(work);
    stuck.resolve();
    return new Promise(() => {});
  },
};

const clock = handClock();
const app = testApplication({
  store,
  clock,
  policy: { ...TEST_POLICY, longestPassMinutes: LONGEST_PASS_MINUTES },
});
const watching = { everyMs: LOOK_EVERY_MS, ending: PROCESS_ENDING };
await serve(
  app,
  process.argv.at(-1) ?? "",
  AccessFileSchema.parse({}),
  "127.0.0.1:0",
  READING_EVERY_MS,
  DAILY_READING_LOOK_EVERY_MS,
  WATCHING_EVERY_MS,
  watching,
);
await stuck.promise;
// The clock goes on while the work is stuck, as the clock of the machine would, until the watch ends the process.
setInterval(() => clock.advance(MS_PER_MINUTE), LOOK_EVERY_MS);
