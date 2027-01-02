import { PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type JobArriving,
  NEVER_STARTS,
  partsOfShopWithMachines,
  readWhatWasToldStuck,
  type ShopWithMachines,
  serveShopWithMachines,
} from "../testing/forge-with-machines.ts";
import { tell } from "../testing/requests.ts";
import { SENDS_IN_ORDER } from "../testing/rounds-recorded.ts";

const STREAMS = ["one", "two", "three", "four"].map((name) => StreamIdSchema.parse(name));
const POLICY = PolicySchema.parse({ ...SENDS_IN_ORDER, maxConcurrentStreams: STREAMS.length });
const LOOKS_TELLING_STUCK = 3;
const MINUTES_UNTIL_NEXT_IS_SENT = LOOKS_TELLING_STUCK + 1;
const RUNS_OF_A_PART = 8;
const PARTS = [1, 2, 3];

const does = fc.constantFrom<JobArriving["does"]>("waits", "waits", "runs", "ended");
const arriving = fc.record({ unit: does, lint: does });
const moments = fc.oneof(
  { weight: 2, arbitrary: fc.constant({ kind: "ask" as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: "cancel" as const }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("jobs" as const), does }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("unit" as const), does }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("away" as const), isAway: fc.boolean() }) },
  { weight: 8, arbitrary: fc.record({ kind: fc.constant("pass" as const), minutes: fc.nat({ max: 4 }) }) },
);
const lives = fc.record({
  arrivingOfEach: fc.tuple(arriving, arriving, arriving, arriving),
  newRunDoes: fc.constantFrom<JobArriving["does"]>("waits", "runs", "ended"),
  askedAtFirst: fc.shuffledSubarray(STREAMS, { minLength: 1 }),
  moments: fc.array(fc.tuple(fc.constantFrom(...STREAMS), moments), { minLength: 8, maxLength: 14 }),
});
type Moment = typeof moments extends fc.Arbitrary<infer Value> ? Value : never;

const reached = { tellings: 0, minutesWaitedBehindRunning: 0, roundsSentPastStuckOnes: 0 };

async function countTellings({ app }: ShopWithMachines): Promise<number> {
  const told = await Promise.all(STREAMS.map((stream) => readWhatWasToldStuck(app, stream)));
  return told.flat().filter(({ type }) => type === "ChecksToldStuck").length;
}

async function passMinutes(shop: ShopWithMachines, minutes: number): Promise<void> {
  for (let minute = 0; minute < minutes; minute++) {
    const before = await countTellings(shop);
    const [running, waiting] = [shop.checks.countJobsThat("runs"), shop.checks.countJobsThat("waits")];
    await shop.letMinutesPass(1);
    const toldNow = (await countTellings(shop)) - before;
    reached.tellings += toldNow;
    if (running === 0) continue;
    expect(toldNow).toBe(0);
    if (waiting > 0) reached.minutesWaitedBehindRunning += 1;
  }
}

async function live(shop: ShopWithMachines, stream: StreamId, moment: Moment): Promise<void> {
  const { app, checks } = shop;
  switch (moment.kind) {
    case "ask":
      return shop.ask(stream);
    case "cancel":
      await tell(app, stream, { type: "CancelStream" });
      return shop.lookAgain();
    case "jobs":
      return checks.letJobsOf(stream, moment.does);
    case "unit":
      return checks.letJobsOf(stream, moment.does, "unit");
    case "away":
      checks.isAway = moment.isAway;
      return;
    case "pass":
      return passMinutes(shop, moment.minutes);
  }
}

async function expectNextRoundSentPastStuck(shop: ShopWithMachines): Promise<void> {
  const { checks, sent } = shop;
  checks.isAway = false;
  checks.newRunDoes = "waits";
  checks.letEveryJob("waits");
  for (const stream of checks.jobsOfNextCommit.keys()) checks.jobsOfNextCommit.set(stream, NEVER_STARTS);
  const last = StreamIdSchema.parse("five");
  await shop.ask(last);
  const wasHeld = !sent().includes(last);
  await passMinutes(shop, (STREAMS.length + 1) * MINUTES_UNTIL_NEXT_IS_SENT);
  expect(sent()).toContain(last);
  if (wasHeld) reached.roundsSentPastStuckOnes += 1;
}

describe("the jobs of any rounds, started, ended and left waiting in any order", () => {
  it.each(PARTS)(
    "are never told stuck while one runs, and hold no round of another stream when none ever starts, part %i",
    async () => {
      await fc.assert(
        fc.asyncProperty(lives, async ({ arrivingOfEach, newRunDoes, askedAtFirst, moments: lived }) => {
          const shop = serveShopWithMachines(partsOfShopWithMachines(POLICY));
          shop.checks.newRunDoes = newRunDoes;
          for (const [index, { unit, lint }] of arrivingOfEach.entries()) {
            const stream = STREAMS[index];
            const jobs = [
              { name: "unit", does: unit },
              { name: "lint", does: lint },
            ];
            if (stream !== undefined) shop.checks.jobsOfNextCommit.set(stream, jobs);
          }
          await shop.ask(...askedAtFirst);
          for (const [stream, moment] of lived) await live(shop, stream, moment);
          await expectNextRoundSentPastStuck(shop);
          shop.closing.beginClosing();
        }),
        { numRuns: RUNS_OF_A_PART },
      );
      for (const times of Object.values(reached)) expect(times).toBeGreaterThan(0);
    },
  );
});
