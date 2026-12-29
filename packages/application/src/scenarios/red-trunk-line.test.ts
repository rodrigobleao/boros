import { type CommitId, MS_PER_MINUTE, MS_PER_SECOND, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { TRUNK_LOOK_INTERVAL_MS } from "../gates/wait-for-trunk.ts";
import { positionsInEntryLine } from "../merge/entry-line.ts";
import { streamsOf } from "../service/front.ts";
import { runUntilIdle } from "../service/run.ts";
import { handNews } from "../testing/beside-lasting-run.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { entriesInOrder } from "../testing/entry-line.ts";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import {
  askForWork,
  BUILD,
  books,
  breakTrunk,
  countRefusals,
  maps,
  mending,
  openShop,
  policyWith,
  prices,
  shopWhoseTrunkBreaks,
  workAfter,
} from "../testing/red-trunk.ts";
import { letWorkSettle, oneStep, plan, statusOf, until } from "../testing/requests.ts";

const WAITS_ON_ITS_WAY_IN = { status: "reverifying", awaits: "checks" };

async function openShopWithStreamsWaiting(...waiting: StreamId[]) {
  const policy = policyWith({ maxConcurrentStreams: 4, maxAttemptsPerStep: 1, replan: { times: 0 } });
  const parts = shopWhoseTrunkBreaks({ policy });
  const shop = openShop(parts);
  const { app, world } = shop;
  let isTrunkAway = true;
  world.onIntegrate = () => {
    if (isTrunkAway) throw new Error("The trunk does not answer.");
    return undefined;
  };
  await askForWork(app, ...waiting);
  breakTrunk(world);
  await askForWork(app, books);
  isTrunkAway = false;
  await workAfter(shop, policy.effectTries.firstPauseSeconds * MS_PER_SECOND);
  for (const stream of waiting) expect(await statusOf(app, stream)).toMatchObject(WAITS_ON_ITS_WAY_IN);
  const positions = async (reader: TestApplication = app) =>
    Object.fromEntries(await positionsInEntryLine(reader, await streamsOf(reader, shop.project)));
  expect(await positions()).toEqual({});
  await workAfter(shop, 1);
  const hasFileOf = (stream: StreamId, commit: CommitId) =>
    world.memory.repository.filesOf(commit).has(`src/${stream}.ts`);
  return { ...shop, parts, positions, hasFileOf };
}

type Shop = Awaited<ReturnType<typeof openShopWithStreamsWaiting>>;

async function workBesideHeldEntry({ app, clock }: Shop, isHeld: () => boolean) {
  await plan(app, prices, oneStep);
  const news = handNews();
  const working = runUntilIdle(app, news.asked);
  await until(isHeld);
  const letTimePass = async (ms: number) => {
    clock.advance(ms);
    news.raise();
    await letWorkSettle();
  };
  return { working, letTimePass };
}

async function holdJudgementOnMovedTrunk(shop: Shop) {
  const { app, checks, world, hasFileOf } = shop;
  await askForWork(app, mending);
  const answered = Promise.withResolvers<void>();
  let asked = 0;
  checks.beforeAnswer = (commit) => {
    if (!hasFileOf(prices, commit)) return undefined;
    asked += 1;
    if (asked === 1) world.memory.repository.land("notes.txt", "from elsewhere\n");
    return asked === 2 ? answered.promise : undefined;
  };
  const work = await workBesideHeldEntry(shop, () => asked === 2);
  return { ...work, endWait: () => work.letTimePass(TRUNK_LOOK_INTERVAL_MS), release: answered.resolve };
}

async function holdMoveOfRedTrunk(shop: Shop) {
  const { checks, world, policy, hasFileOf } = shop;
  const { onChecks } = checks;
  let isGone = false;
  checks.onChecks = (commit) => (isGone || hasFileOf(prices, commit) ? { kind: "passed" } : onChecks(commit));
  const answered = Promise.withResolvers<void>();
  const integrate = world.integrate.bind(world);
  let asked = 0;
  world.integrate = async (...change) => {
    asked += 1;
    if (asked === 1) await answered.promise;
    return integrate(...change);
  };
  const work = await workBesideHeldEntry(shop, () => asked === 1);
  const endWait = () => {
    isGone = true;
    return work.letTimePass(policy.revisit.afterMinutes * MS_PER_MINUTE);
  };
  return { ...work, endWait, release: answered.resolve };
}

const WAYS_THE_WAIT_ENDS = [
  {
    how: "the trunk moved, while another is judged on top of the new one",
    holdEntry: holdJudgementOnMovedTrunk,
    enteredBefore: [mending],
  },
  {
    how: "the check passes there, while the trunk is asked to take another",
    holdEntry: holdMoveOfRedTrunk,
    enteredBefore: [],
  },
];

describe.each(WAYS_THE_WAIT_ENDS)(
  "a stream that waited on its way in and comes back because $how",
  ({ holdEntry, enteredBefore }) => {
    const comeBackBehindHeldEntry = async () => {
      const shop = await openShopWithStreamsWaiting(maps);
      const held = await holdEntry(shop);
      expect(await shop.positions()).toEqual({ prices: { position: 1, streamsInLine: 1 } });
      const isJudged = (commit: CommitId) => shop.hasFileOf(maps, commit);
      const judgedBefore = shop.checks.judged.filter(isJudged).length;
      await held.endWait();
      expect(await shop.positions()).toEqual({
        prices: { position: 1, streamsInLine: 2 },
        maps: { position: 2, streamsInLine: 2 },
      });
      const judgedSince = () => shop.checks.judged.filter(isJudged).slice(judgedBefore);
      expect(judgedSince()).toEqual([]);
      return { ...shop, ...held, judgedSince };
    };

    it("stands behind that one, is judged on top of what it left, and enters after it", async () => {
      const { app, working, release, judgedSince, hasFileOf } = await comeBackBehindHeldEntry();
      expect(await statusOf(app, maps)).toMatchObject(WAITS_ON_ITS_WAY_IN);
      release();
      await working;
      expect(entriesInOrder(app)).toEqual([...enteredBefore, prices, maps]);
      expect(judgedSince().map((commit) => hasFileOf(prices, commit))).toEqual([true]);
      expect(await countRefusals(app, maps, prices)).toEqual([0, 0]);
    });

    it("stands behind it also for the boros that starts after this one died, and enters after it", async () => {
      const { parts, positions } = await comeBackBehindHeldEntry();
      const next = testApplication({ ...parts, ids: sequentialIds("next") });
      expect(await positions(next)).toEqual({
        prices: { position: 1, streamsInLine: 2 },
        maps: { position: 2, streamsInLine: 2 },
      });
      await runUntilIdle(next);
      expect(entriesInOrder(next)).toEqual([...enteredBefore, prices, maps]);
    });
  },
);

describe("two streams that waited on their way in and come back at once", () => {
  it("go on one after the other, in the order they became ready, each judged once on top of what the one before left", async () => {
    const shop = await openShopWithStreamsWaiting(maps, prices);
    const { app, checks, world, hasFileOf } = shop;
    const judgedBefore = checks.judged.length;
    world.memory.repository.land(BUILD, "works again\n");
    await workAfter(shop, TRUNK_LOOK_INTERVAL_MS);

    expect(entriesInOrder(app)).toEqual([maps, prices]);
    const judged = checks.judged.slice(judgedBefore);
    expect(judged.map((commit) => [maps, prices].filter((stream) => hasFileOf(stream, commit)))).toEqual([
      [maps],
      [maps, prices],
    ]);
  });
});
