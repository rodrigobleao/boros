import { MS_PER_MINUTE, MS_PER_SECOND, PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import * as fc from "fast-check";
import { beforeEach, describe, expect, it } from "vitest";
import { START_OF_LOG } from "../log/cursor.ts";
import { statusOf, tell } from "../testing/requests.ts";
import { SHOP as ORIGIN } from "../testing/rounds-asked.ts";
import {
  type JobsAtForge,
  partsOfShopInOrder,
  type ServedShop,
  serveShopInOrder,
} from "../testing/rounds-in-line.ts";
import { SENDS_IN_ORDER } from "../testing/rounds-recorded.ts";
import { sayUrgency } from "../testing/urgency.ts";

const LOOK_MS = 15 * MS_PER_SECOND;
const TIME_TO_LIST_JOBS_MS = 3 * MS_PER_MINUTE;
const STREAMS = ["one", "two", "three", "four"].map((name) => StreamIdSchema.parse(name));
const jobs = fc.constantFrom<JobsAtForge>("job_waits", "no_job_waits", "not_listed", "forge_away");
const RUNS_OF_A_PART = 20;
const PARTS = [1, 2, 3];
const POLICY = PolicySchema.parse({ ...SENDS_IN_ORDER, maxConcurrentStreams: STREAMS.length });
const LOOKS_FOR_ALL_TO_LEAVE = 3 * STREAMS.length;

const moments = fc.oneof(
  { weight: 3, arbitrary: fc.constant({ kind: "ask" as const }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("urgency" as const), urgent: fc.boolean() }) },
  { weight: 1, arbitrary: fc.constant({ kind: "cancel" as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: "resume" as const }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("jobs" as const), jobs }) },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("jobs of all" as const), jobs }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("pass" as const), trunkMoves: fc.boolean() }) },
  { weight: 6, arbitrary: fc.constant({ kind: "look" as const }) },
);
const lives = fc.record({
  jobsAtFirst: jobs,
  askedAtFirst: fc.shuffledSubarray(STREAMS, { minLength: 2 }),
  moments: fc.array(fc.tuple(fc.constantFrom(...STREAMS), moments), { minLength: 8, maxLength: 20 }),
});

type Moment = typeof moments extends fc.Arbitrary<infer Value> ? Value : never;

type RoundAwaited = {
  readonly stream: StreamId;
  readonly isEntry: boolean;
  readonly isUrgent: boolean;
  readonly askedAt: number;
  readonly sentAt: number | undefined;
};

async function readRoundsAwaited({ app }: ServedShop): Promise<RoundAwaited[]> {
  const { recorded, streamsKnown } = await app.store.transaction(async (tx) => ({
    recorded: await tx.eventsAfter(ORIGIN, START_OF_LOG, await tx.lastCursor()),
    streamsKnown: await tx.streams(),
  }));
  const awaited: RoundAwaited[] = [];
  for (const stream of streamsKnown) {
    const { status } = await statusOf(app, stream);
    if (status !== "checking" && status !== "reverifying") continue;
    const own = recorded.filter(({ event }) => event.meta.stream === stream);
    const asking = own.findLast(({ event: { body } }) =>
      ["ChecksAwaited", "StreamResumed"].includes(body.type),
    );
    const urgency = own.findLast(({ event: { body } }) =>
      ["UrgencySaid", "UrgencyTakenBack"].includes(body.type),
    );
    if (asking === undefined) continue;
    const sent = own.find(({ cursor, event }) => cursor > asking.cursor && event.body.type === "ChecksSent");
    awaited.push({
      stream,
      isEntry: status === "reverifying",
      isUrgent: urgency?.event.body.type === "UrgencySaid",
      askedAt: asking.cursor,
      sentAt: sent?.event.meta.occurredAt,
    });
  }
  return awaited;
}

function isHeldAt(shop: ServedShop, awaited: readonly RoundAwaited[], now: number): boolean {
  return awaited.some(({ stream, sentAt }) => {
    if (sentAt === undefined) return false;
    const kind = shop.checks.jobsOf.get(stream);
    return kind === "job_waits" || (kind === "not_listed" && now - sentAt < TIME_TO_LIST_JOBS_MS);
  });
}

function findFirstOfLine(awaited: readonly RoundAwaited[]): StreamId | undefined {
  const line = awaited.filter(({ isEntry, sentAt }) => !isEntry && sentAt === undefined);
  const inOrder = line.toSorted(
    (one, other) => Number(other.isUrgent) - Number(one.isUrgent) || one.askedAt - other.askedAt,
  );
  return inOrder[0]?.stream;
}

const listSentOutOfLine = (awaited: readonly RoundAwaited[]) =>
  awaited.filter(({ isEntry, sentAt }) => !isEntry && sentAt !== undefined).map(({ stream }) => stream);

async function live(shop: ServedShop, stream: StreamId, moment: Moment, step: number): Promise<void> {
  const { app, checks, world } = shop;
  switch (moment.kind) {
    case "ask":
      return shop.ask(stream);
    case "urgency":
      await sayUrgency(app, stream, moment.urgent);
      return shop.lookAgain();
    case "cancel":
      await tell(app, stream, { type: "CancelStream" });
      return shop.lookAgain();
    case "resume":
      await tell(app, stream, { type: "ResumeStream" });
      return shop.lookAgain();
    case "jobs":
      checks.jobsOf.set(stream, moment.jobs);
      return;
    case "jobs of all":
      for (const each of STREAMS) checks.jobsOf.set(each, moment.jobs);
      return;
    case "pass":
      if (moment.trunkMoves) world.memory.repository.land(`notes-${step}.txt`, "from elsewhere\n");
      if (checks.streamsJudged().includes(stream)) checks.answerLastRoundOf(stream);
      return shop.lookAgain();
    case "look":
      return shop.letTimePass(LOOK_MS);
  }
}

const reached = { turnsThatCame: 0, looksWhileHeld: 0, entriesSent: 0 };

beforeEach(() => {
  Object.assign(reached, { turnsThatCame: 0, looksWhileHeld: 0, entriesSent: 0 });
});

async function expectTurnsKeptThrough(
  shop: ServedShop,
  [stream, moment]: readonly [StreamId, Moment],
  step: number,
): Promise<void> {
  const before = await readRoundsAwaited(shop);
  const lookedAfterMs = moment.kind === "look" ? LOOK_MS : 0;
  const isHeld = isHeldAt(shop, before, shop.clock.now() + lookedAfterMs);
  await live(shop, stream, moment, step);
  const after = await readRoundsAwaited(shop);

  const entries = after.filter(({ isEntry }) => isEntry);
  const isFirstToEnterSent = entries.length === 0 || entries.some(({ sentAt }) => sentAt !== undefined);
  expect(isFirstToEnterSent).toBe(true);
  reached.entriesSent += entries.length;

  const first = findFirstOfLine(before);
  if (moment.kind !== "look" || first === undefined) return;
  if (isHeld) {
    expect(listSentOutOfLine(after)).toEqual(listSentOutOfLine(before));
    reached.looksWhileHeld += 1;
  } else {
    expect(listSentOutOfLine(after)).toContain(first);
    reached.turnsThatCame += 1;
  }
}

async function expectEveryRoundToLeave(shop: ServedShop): Promise<void> {
  for (const stream of STREAMS) shop.checks.jobsOf.set(stream, "no_job_waits");
  shop.checks.passAllFromNowOn();
  for (let look = 0; look < LOOKS_FOR_ALL_TO_LEAVE; look++) await shop.letTimePass(LOOK_MS);
  for (const stream of await shop.app.store.transaction((tx) => tx.streams()))
    expect(["merged", "parked"]).toContain((await statusOf(shop.app, stream)).status);
  await shop.close();
}

describe("the rounds of any streams, asked, made urgent, cancelled and judged in any order", () => {
  it.each(PARTS)(
    "leave at once into the trunk, else in their turn at a look where no job waits, and all of them in the end, part %i",
    async () => {
      await fc.assert(
        fc.asyncProperty(lives, async ({ jobsAtFirst, askedAtFirst, moments: lived }) => {
          const shop = serveShopInOrder(partsOfShopInOrder({ policy: POLICY }));
          for (const stream of STREAMS) shop.checks.jobsOf.set(stream, jobsAtFirst);
          await shop.ask(...askedAtFirst);
          for (const [step, moment] of lived.entries()) await expectTurnsKeptThrough(shop, moment, step);
          await expectEveryRoundToLeave(shop);
        }),
        { numRuns: RUNS_OF_A_PART },
      );
      for (const times of Object.values(reached)) expect(times).toBeGreaterThan(0);
    },
  );
});
