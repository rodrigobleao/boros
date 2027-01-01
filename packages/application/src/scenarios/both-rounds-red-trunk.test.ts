import { type CommitId, MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { listRedTrunksOf } from "../gates/red-trunk.ts";
import { CheckOnTrunkSchema } from "../merge/check-on-trunk.ts";
import { positionsInEntryLine } from "../merge/entry-line.ts";
import { streamsOf } from "../service/front.ts";
import {
  type BothRoundsBench,
  holdRunsFromNowOn,
  LAST_GATE_REFUSES,
  letStreamEnter,
  planBlogWithRunHeld,
  REMOTE_REFUSES,
  workByHand,
  workUntilRemoteIsAsked,
} from "../testing/both-rounds-by-hand.ts";
import { ROOMY_BYTES } from "../testing/disk.ts";
import { PROJECT_WITH_ENTRY_GATE, READ_BY_A_REVIEWER } from "../testing/entry-gates.ts";
import { second } from "../testing/entry-line.ts";
import type { TestApplication } from "../testing/fakes.ts";
import { directoryOf } from "../testing/projects.ts";
import { letWorkSettle, oneStep, plan, statusOf, stream, until } from "../testing/requests.ts";
import { BLOG, ofBlog } from "../testing/stopped-queues.ts";
import { RecordedTroubles } from "../testing/troubles.ts";

const { organization, id: project } = PROJECT_WITH_ENTRY_GATE;

const besideBlogWithPlaces = (maxConcurrentStreams: number) => ({
  policy: { ...READ_BY_A_REVIEWER, maxConcurrentStreams, disk: { floorGigabytes: 1 } },
  projects: directoryOf(PROJECT_WITH_ENTRY_GATE, BLOG),
});

async function sayTrunkIsRed({ app, clock }: BothRoundsBench): Promise<void> {
  const red = CheckOnTrunkSchema.parse({
    kind: "red",
    organization,
    project,
    trunk: app.world.trunk,
    gate: "static",
    timesAsked: 1,
    waiting: [],
    returned: [],
    foundAt: clock.now(),
    askedAt: clock.now(),
    printed: "expected 2, got 3",
  });
  await app.store.transaction((tx) => tx.keepCheckOnTrunk(red));
}

async function readStreamsWaitingForTrunk(app: TestApplication): Promise<number> {
  const checks = await app.store.transaction((tx) => tx.checksOnTrunkOf({ organization, project }));
  return checks.flatMap(({ waiting }) => waiting).length;
}

type Work = Awaited<ReturnType<typeof workUntilRemoteIsAsked>>;

async function beginWaitForTrunk({ app, remote }: Work): Promise<void> {
  remote.answer(1, REMOTE_REFUSES);
  await until(async () => (await readStreamsWaitingForTrunk(app)) === 1);
  await letWorkSettle();
}

async function endWaitForTrunk({ app, clock, lookAgain }: Work): Promise<void> {
  app.world.memory.repository.land("mended.txt", "works again\n");
  clock.advance(MS_PER_MINUTE);
  await lookAgain();
  expect(await readStreamsWaitingForTrunk(app)).toBe(0);
}

async function enterOnMendedTrunk({ app, remote, lastGates, working }: Work): Promise<void> {
  const answerAll = (async () => {
    for (let asked = 0; (await statusOf(app, stream)).status !== "merged"; await Promise.resolve()) {
      for (; asked < remote.askedAbout.length; asked++) remote.answer(asked + 1);
      for (let round = 1; round <= lastGates.askedAbout.length; round++) lastGates.answer(round);
    }
  })();
  await Promise.all([working, answerAll]);
  expect(app.world.trunk).toBe(lastGates.askedAbout.at(-1));
}

async function holdSecondOnItsWayIn({ app }: Work) {
  const onTop = Promise.withResolvers<void>();
  const { putOnTopOfTrunk } = app.world;
  let isHeld = false;
  app.world.putOnTopOfTrunk = async (shop, id, head: CommitId) => {
    if (id === second && !isHeld) {
      isHeld = true;
      await onTop.promise;
    }
    return putOnTopOfTrunk(shop, id, head);
  };
  await plan(app, second, oneStep);
  return { untilHeld: () => until(() => isHeld), letSecondIn: onTop.resolve };
}

const readPositions = async (app: TestApplication) =>
  Object.fromEntries(await positionsInEntryLine(app, await streamsOf(app, PROJECT_WITH_ENTRY_GATE)));

describe("unheld gates under way when the wait for the remote becomes one for a red trunk", () => {
  it("end and count, and hold the place of their stream until then", async () => {
    const work = await workUntilRemoteIsAsked({ ...besideBlogWithPlaces(1), whenBothAreNext: sayTrunkIsRed });
    const { app, lastGates, lookAgain } = work;
    await beginWaitForTrunk(work);
    const { leavePlaceOfBlog } = await planBlogWithRunHeld(app);
    await lookAgain();
    expect((await statusOf(app, ofBlog)).status).toBe("ready");

    lastGates.answer(1);
    await lookAgain();
    expect(await statusOf(app, stream)).toMatchObject({
      status: "reverifying",
      awaits: "checks",
      unheld: { hasPassed: true },
    });
    expect((await statusOf(app, ofBlog)).status).toBe("running");

    leavePlaceOfBlog();
    await endWaitForTrunk(work);
    await enterOnMendedTrunk(work);
  });

  it("leave their stream behind the one that is entering when it comes back, and still hold its place", async () => {
    const work = await workUntilRemoteIsAsked({ ...besideBlogWithPlaces(2), whenBothAreNext: sayTrunkIsRed });
    const { app, remote, lastGates, lookAgain } = work;
    await beginWaitForTrunk(work);
    const { untilHeld, letSecondIn } = await holdSecondOnItsWayIn(work);
    await lookAgain();
    await untilHeld();
    expect(await readPositions(app)).toEqual({ [second]: { position: 1, streamsInLine: 1 } });

    await endWaitForTrunk(work);
    expect(await readPositions(app)).toEqual({
      [second]: { position: 1, streamsInLine: 2 },
      [stream]: { position: 2, streamsInLine: 2 },
    });
    const { leavePlaceOfBlog } = await planBlogWithRunHeld(app);
    await lookAgain();
    expect((await statusOf(app, ofBlog)).status).toBe("ready");
    expect(remote.askedAbout).toHaveLength(1);

    lastGates.answer(1);
    await lookAgain();
    expect((await statusOf(app, ofBlog)).status).toBe("running");
    leavePlaceOfBlog();
    letSecondIn();
    await enterOnMendedTrunk(work);
    expect((await statusOf(app, second)).status).toBe("merged");
  });
});

describe("a wait for a red trunk that the refusal of the unheld gates drops", () => {
  const RED_TRUNK = "the check static that refuses the trunk of the project shop";

  async function workBesideRedTrunk() {
    const troubles = new RecordedTroubles();
    const work = await workUntilRemoteIsAsked({ troubles, whenBothAreNext: sayTrunkIsRed });
    return { ...work, troubles, ...holdRunsFromNowOn(work.app) };
  }

  it("is no longer counted, shown or told as one of a stream that waits", async () => {
    const work = await workBesideRedTrunk();
    const { app, lastGates, troubles, listRunsHeld, letRunsGoOn } = work;
    await beginWaitForTrunk(work);
    expect(await listRedTrunksOf(app, PROJECT_WITH_ENTRY_GATE)).toMatchObject([{ streams: [stream] }]);
    expect(troubles.lastToldOf(RED_TRUNK)).toHaveLength(1);

    lastGates.answer(1, LAST_GATE_REFUSES);
    await until(() => listRunsHeld().length === 1);
    expect(await readStreamsWaitingForTrunk(app)).toBe(0);
    expect(await listRedTrunksOf(app, PROJECT_WITH_ENTRY_GATE)).toEqual([]);
    const ends = troubles.told.flatMap(({ about, wrong }) => (about === RED_TRUNK ? wrong.slice(0, 1) : []));
    expect(ends.at(-1)).toBe(
      `The wait for the trunk of the project shop, red at ${app.world.trunk} for the check static, is over: no stream waits for it any more.`,
    );
    letRunsGoOn();
    await letStreamEnter(work, { remote: 2, lastGates: 2 });
    await work.working;
  });

  it("does not begin when the refusal comes while the trunk is read", async () => {
    const work = await workBesideRedTrunk();
    const { app, remote, lastGates, listRunsHeld } = work;
    const head = Promise.withResolvers<void>();
    const { trunkHead } = app.world;
    let isRead = false;
    app.world.trunkHead = async () => {
      isRead = true;
      await head.promise;
      return trunkHead();
    };
    remote.answer(1, REMOTE_REFUSES);
    await until(() => isRead);
    lastGates.answer(1, LAST_GATE_REFUSES);
    await letWorkSettle();
    expect(listRunsHeld()).toEqual([]);

    head.resolve();
    await until(() => listRunsHeld().length === 1);
    expect(await readStreamsWaitingForTrunk(app)).toBe(0);
  });

  it("tells no trouble when its look at the trunk fails after that", async () => {
    const work = await workBesideRedTrunk();
    const { app, clock, lastGates, troubles, lookAgain, listRunsHeld } = work;
    await beginWaitForTrunk(work);
    const head = Promise.withResolvers<CommitId>();
    let isRead = false;
    app.world.trunkHead = () => {
      isRead = true;
      return head.promise;
    };
    clock.advance(MS_PER_MINUTE);
    await lookAgain();
    expect(isRead).toBe(true);
    lastGates.answer(1, LAST_GATE_REFUSES);
    await letWorkSettle();

    head.reject(new Error("The remote cannot be read."));
    await until(() => listRunsHeld().length === 1);
    const wrong = troubles.told.filter((telling) => telling.wrong.length > 0);
    expect(new Set(wrong.map(({ about }) => about))).toEqual(new Set([RED_TRUNK]));
  });
});

describe("unheld gates not yet under way when the wait for the remote becomes one for a red trunk", () => {
  const holdForDisk = async (bench: BothRoundsBench) => {
    await sayTrunkIsRed(bench);
    if (bench.remote.askedAbout.length === 0) bench.disk.free = 0;
  };

  it("do not start and take no place meanwhile, and wait with the remote for the turn of their stream", async () => {
    const work = await workUntilRemoteIsAsked({ ...besideBlogWithPlaces(1), whenBothAreNext: holdForDisk });
    const { app, disk, remote, lastGates } = work;
    await beginWaitForTrunk(work);
    await work.working;
    disk.free = ROOMY_BYTES;
    const { leavePlaceOfBlog } = await planBlogWithRunHeld(app);
    const beside = workByHand(app);
    await letWorkSettle();
    expect((await statusOf(app, ofBlog)).status).toBe("running");
    leavePlaceOfBlog();
    await beside.working;

    const { untilHeld, letSecondIn } = await holdSecondOnItsWayIn(work);
    const later = { ...work, ...workByHand(app) };
    await untilHeld();
    await endWaitForTrunk(later);
    await later.lookAgain();
    expect([remote.askedAbout.length, lastGates.askedAbout.length]).toEqual([1, 0]);

    letSecondIn();
    await enterOnMendedTrunk(later);
    expect((await statusOf(app, second)).status).toBe("merged");
  });
});
