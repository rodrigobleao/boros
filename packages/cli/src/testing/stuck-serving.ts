import { AccessFileSchema } from "@boros/api";
import type { WorkStore } from "@boros/application";
import { handClock, MemoryStore, TEST_POLICY, testApplication } from "@boros/application/testing";
import { MS_PER_MINUTE } from "@boros/kernel";
import { WATCHING_EVERY_MS } from "../log-watch.ts";
import { PROPOSING_EVERY_MS } from "../proposals.ts";
import { READING_EVERY_MS } from "../readings.ts";
import { serve } from "../serve.ts";
import { PROCESS_ENDING } from "../watch.ts";

/**
 * A boros that serves and whose work gets stuck in its first pass, for the test that sees the
 * process end by itself: `node stuck-serving.ts <data folder>`. Its store answers the transaction
 * in which boros ends what a boros that died left under way, before its door opens, and never
 * answers another. It needs no vendor and no network beyond a port of this machine.
 */

/** The shortest limit there is, so that a minute of the hand clock is past it. */
const LONGEST_PASS_MINUTES = 1;

/** How often the watch looks, and the hand clock moves a minute on: the process ends soon after it is stuck. */
const LOOK_EVERY_MS = 10;

/** How many transactions the store answers: the one of the start of boros. */
const ANSWERED_TRANSACTIONS = 1;

const memory = new MemoryStore();
const stuck = Promise.withResolvers<void>();
let asked = 0;
const store: WorkStore = {
  close: () => memory.close(),
  transaction: (work) => {
    asked += 1;
    if (asked <= ANSWERED_TRANSACTIONS) return memory.transaction(work);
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
  PROPOSING_EVERY_MS,
  WATCHING_EVERY_MS,
  watching,
);
await stuck.promise;
// The clock goes on while the work is stuck, as the clock of the machine would, until the watch ends the process.
setInterval(() => clock.advance(MS_PER_MINUTE), LOOK_EVERY_MS);
