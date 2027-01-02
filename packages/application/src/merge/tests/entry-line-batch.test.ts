import { MS_PER_MINUTE, PolicySchema, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { streamsOf } from "../../service/front.ts";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import {
  type BatchByHand,
  keepByHand,
  leaveNoticeBeforeWorkOf,
  noteIntegrationsThatFail,
} from "../../testing/batches-kept.ts";
import { handClock } from "../../testing/clocks.ts";
import { first, further, kindsInLogOf, second, third, workWithRunsHeld } from "../../testing/entry-line.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, tell } from "../../testing/requests.ts";
import {
  BLOG,
  leaveRunAskedByDeadProcess,
  ofBlog,
  planInBlog,
  withBlogBesideShop,
} from "../../testing/stopped-queues.ts";
import { positionsInEntryLine } from "../entry-line.ts";

const FITS_WHOLE_LINE = 4;
const PAUSE_SECONDS = 600;
const PAUSE_MS = 10 * MS_PER_MINUTE;
const policyWithPlaces = (maxConcurrentStreams: number) =>
  PolicySchema.parse({
    ...TEST_POLICY,
    maxConcurrentStreams,
    streamsEnteringTogether: FITS_WHOLE_LINE,
    effectTries: { firstPauseSeconds: PAUSE_SECONDS, maxPauseSeconds: PAUSE_SECONDS },
  });

async function leaveInLine(streams: readonly StreamId[], places = streams.length) {
  const clock = handClock();
  const app = withBlogBesideShop(testApplication({ clock, policy: policyWithPlaces(places) }));
  const ordered = noteIntegrationsThatFail(app);
  for (const id of streams) await plan(app, id, oneStep);
  await runUntilIdle(app);
  expect(ordered).toEqual(streams.slice(0, 1));
  return { app, clock, ordered };
}

type Shop = Awaited<ReturnType<typeof leaveInLine>>;

async function listNextOrdered({ app, clock, ordered }: Shop): Promise<StreamId[]> {
  const before = ordered.length;
  clock.advance(PAUSE_MS);
  await runUntilIdle(app);
  return ordered.slice(before);
}

async function listInTurn({ app }: Shop, project = TEST_PROJECT): Promise<StreamId[]> {
  const positions = [...(await positionsInEntryLine(app, await streamsOf(app, project)))];
  expect(positions.map(([, { position }]) => position)).toEqual(positions.map((_, index) => index + 1));
  for (const [, { streamsInLine }] of positions) expect(streamsInLine).toBe(positions.length);
  return positions.map(([id]) => id);
}

function noteEachWhosePlaceIsRead({ app, ordered }: Shop): void {
  app.world.trunkCommitUnder = async (_, stream) => {
    ordered.push(stream);
    throw new Error("The remote did not answer.");
  };
  app.world.moveTrunkToLastOfBatch = async (_, last) => {
    ordered.push(last);
    throw new Error("The remote did not answer.");
  };
}

type Stage = {
  readonly when: string;
  readonly batch: BatchByHand;
  readonly goOn: readonly StreamId[];
  readonly inTurn?: readonly StreamId[];
};

const AS_THEY_BECAME_READY = [first, second, third];

const STAGES: readonly Stage[] = [
  { when: "nobody stands", batch: {}, goOn: [first] },
  { when: "the first stands and another fits", batch: { standing: [first] }, goOn: [second] },
  {
    when: "as many stand as the batch may have",
    batch: { standing: [first, second], nextMayHave: 2 },
    goOn: [second],
  },
  {
    when: "the next of the line has left the batch",
    batch: { standing: [first], left: [second] },
    goOn: [first],
  },
  {
    when: "the batch is closed",
    batch: { stage: "closed", standing: [first, second] },
    goOn: [second],
  },
  { when: "the batch passed", batch: { stage: "passed", standing: [first, second] }, goOn: [second] },
  {
    when: "the batch enters, and one of it is out of the line by now",
    batch: { stage: "entering", standing: [second, further, third] },
    goOn: [third],
    inTurn: [second, third, first],
  },
  {
    when: "one that stood is out of the line",
    batch: { stage: "closed", standing: [second, further] },
    goOn: [first],
  },
  {
    when: "some must enter alone",
    batch: { alone: [third, second], nextMayHave: 1 },
    goOn: [third],
    inTurn: [third, second, first],
  },
  {
    when: "one that must enter alone stands",
    batch: { stage: "closed", standing: [second], alone: [third], nextMayHave: 1 },
    goOn: [second],
    inTurn: [second, third, first],
  },
];

describe("the line to the trunk while the record of a batch is kept for its project", () => {
  it.each(STAGES)(
    "lets no other than $goOn go on when $when",
    async ({ batch, goOn, inTurn = AS_THEY_BECAME_READY }) => {
      const shop = await leaveInLine(AS_THEY_BECAME_READY);
      await keepByHand(shop.app, batch);
      noteEachWhosePlaceIsRead(shop);
      const logs = () => Promise.all(AS_THEY_BECAME_READY.map((id) => historyOf(shop.app, id)));
      const logsBefore = await logs();

      expect(await listInTurn(shop)).toEqual(inTurn);
      expect(await listNextOrdered(shop)).toEqual(goOn);
      expect(await logs()).toEqual(logsBefore);
    },
  );

  it("lets a batch grow up to the number of the policy while its record names no number", async () => {
    const shop = await leaveInLine([first, second, third, further]);
    await keepByHand(shop.app, { standing: [first, second, third] });
    expect(await listNextOrdered(shop)).toEqual([further]);
  });

  it("is the one of today for a project with no record, whatever another project has", async () => {
    const shop = await leaveInLine([first, second]);
    await planInBlog(shop.app);
    await runUntilIdle(shop.app);
    await keepByHand(shop.app, { standing: [ofBlog, first], left: [second] }, BLOG);

    expect(await listInTurn(shop)).toEqual([first, second]);
    expect(await listInTurn(shop, BLOG)).toEqual([ofBlog]);
    expect((await listNextOrdered(shop)).toSorted()).toEqual([first, ofBlog].toSorted());
  });

  it("leaves the places to others while it lets one go on, and wakes the work when that one is tried again", async () => {
    const shop = await leaveInLine(AS_THEY_BECAME_READY, 2);
    const { app, clock } = shop;
    await keepByHand(app, { standing: [first] });
    expect(await listNextOrdered(shop)).toEqual([second]);
    const secondTriedAgainAt = clock.now() + PAUSE_MS;
    clock.advance(1);
    await plan(app, further, oneStep);
    await runUntilIdle(app);
    expect((await statusOf(app, further)).status).toBe("integrating");
    expect(await nextWake(app)).toBe(secondTriedAgainAt);
  });

  it("still carries out a notice of one behind the one that goes on", async () => {
    const shop = await leaveInLine([first, second]);
    await keepByHand(shop.app, { standing: [first] });
    await leaveNoticeBeforeWorkOf(shop.app, first);
    expect(await listNextOrdered(shop)).toEqual([second]);
    const left = await shop.app.store.transaction((tx) => tx.pendingEffects());
    expect(left.map(({ effect }) => effect.kind)).toEqual(["Integrate", "Integrate"]);
  });
});

describe("a stream that left the batch under way", () => {
  const UNDER_WAY: readonly BatchByHand[] = [
    { stage: "gathering", standing: [first] },
    { stage: "closed", standing: [first] },
    { stage: "passed", standing: [first] },
    { stage: "entering", standing: [first] },
  ];

  it.each(UNDER_WAY)(
    "does not start, and leaves its place to another, while the batch is $stage",
    async (batch) => {
      const shop = await leaveInLine([first], 1);
      const { app, clock } = shop;
      await keepByHand(app, { ...batch, left: [third] });
      await plan(app, third, oneStep);
      clock.advance(1);
      await runUntilIdle(app);
      expect(await kindsInLogOf(app, third)).toEqual(["StreamPlanned"]);
      expect(await nextWake(app)).toBe(clock.now() - 1 + PAUSE_MS);

      app.world.onIntegrate = () => undefined;
      clock.advance(PAUSE_MS);
      await runUntilIdle(app);
      expect((await statusOf(app, first)).status).toBe("merged");
      expect((await statusOf(app, third)).status).toBe("merged");
    },
  );

  it("goes on as today when nobody stands in that batch, since nothing is under it", async () => {
    const shop = await leaveInLine([first], 2);
    await keepByHand(shop.app, { left: [third] });
    await plan(shop.app, third, oneStep);
    await runUntilIdle(shop.app);
    expect((await statusOf(shop.app, third)).status).toBe("integrating");
  });

  it("has the run that it asked for before held, ends at once when it is cancelled, and is held again once it is taken up", async () => {
    const clock = handClock();
    const app = testApplication({ clock, policy: policyWithPlaces(2) });
    const { world } = app;
    noteIntegrationsThatFail(app);
    await plan(app, second, oneStep);
    await runUntilIdle(app);
    await leaveRunAskedByDeadProcess(app);
    await keepByHand(app, { standing: [second], left: [first] });
    const runsBefore = world.requests.length;
    await runUntilIdle(app);
    expect((await statusOf(app, first)).status).toBe("running");
    await plan(app, third, oneStep);
    await runUntilIdle(app);
    expect((await statusOf(app, third)).status).toBe("integrating");

    await tell(app, first, { type: "CancelStream" });
    await runUntilIdle(app);
    expect((await statusOf(app, first)).status).toBe("parked");
    expect(world.notices.map(({ stream }) => stream)).toEqual([first]);
    clock.advance(1);
    await tell(app, first, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect((await statusOf(app, first)).status).toBe("ready");
    expect(world.requests.slice(runsBefore).map(({ workspace }) => workspace.stream)).toEqual([third]);
  });

  it("keeps its place while work of it is still under way here", async () => {
    const app = testApplication({ clock: handClock(), policy: policyWithPlaces(2) });
    noteIntegrationsThatFail(app);
    await plan(app, second, oneStep);
    await runUntilIdle(app);
    const { working, endRunOf, lookAgain } = workWithRunsHeld(app);
    await plan(app, first, oneStep);
    await lookAgain();
    await keepByHand(app, { standing: [second], left: [first] });
    await plan(app, third, oneStep);
    await lookAgain();
    expect((await statusOf(app, first)).status).toBe("running");
    expect((await statusOf(app, third)).status).toBe("ready");

    await endRunOf(first);
    await endRunOf(third);
    await working;
    expect((await statusOf(app, first)).status).toBe("verifying");
    expect((await statusOf(app, third)).status).toBe("integrating");
  });
});
