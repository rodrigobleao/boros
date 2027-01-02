import { MS_PER_MINUTE, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { TRUNK_LOOK_INTERVAL_MS } from "../gates/wait-for-trunk.ts";
import { ROUND_LOOK_INTERVAL_MS } from "../sending/line-of-rounds.ts";
import { runUntilIdle } from "../service/run.ts";
import { NO_JOB_WAITS, tellOneJobWaitsBehindRunning } from "../testing/checks.ts";
import {
  askForWork,
  BROKEN,
  BUILD,
  books,
  breakTrunk,
  countRefusals,
  maps,
  openShop,
  policyWith,
  prices,
  shopWhoseTrunkBreaks,
  workAfter,
} from "../testing/red-trunk.ts";
import { historyOf, oneStep, plan, statusOf } from "../testing/requests.ts";
import { letWorkOfSeveralStreamsSettle, streamsOffered } from "../testing/rounds-in-line.ts";
import { sendingsRecordedIn } from "../testing/rounds-recorded.ts";

const ORDERED = policyWith({
  maxAttemptsPerStep: 1,
  replan: { times: 0 },
  gates: { rerunsOnFailure: 0, sendChecksInOrder: true },
});
const UNORDERED = policyWith({ maxAttemptsPerStep: 1, replan: { times: 0 } });
const REVISIT_MS = ORDERED.revisit.afterMinutes * MS_PER_MINUTE;

type Shop = ReturnType<typeof openShop>;

const mendTrunk = ({ world }: Shop) => world.memory.repository.land(BUILD, "works again\n");

async function openWithTwoWaitingForTrunk() {
  const shop = openShop(shopWhoseTrunkBreaks({ policy: ORDERED }));
  breakTrunk(shop.world);
  await askForWork(shop.app, prices);
  await askForWork(shop.app, books, maps);
  await workAfter(shop, ROUND_LOOK_INTERVAL_MS);
  shop.world.log.splice(0);
  return shop;
}

async function roundsSentBy({ app }: Shop, stream: StreamId): Promise<string[]> {
  return sendingsRecordedIn(await historyOf(app, stream)).map(({ round }) => round);
}

describe("rounds that go out anew after a refused trunk, when the policy orders the rounds", () => {
  it.each([
    { how: "the trunk is mended", ms: TRUNK_LOOK_INTERVAL_MS, end: mendTrunk },
    {
      how: "the check passes there",
      ms: REVISIT_MS,
      end: ({ checks }: Shop) => {
        checks.onChecks = () => ({ kind: "passed" });
      },
    },
  ])("take their turns once $how: one leaves, and the next only once no job of it waits", async (wait) => {
    const shop = await openWithTwoWaitingForTrunk();
    const { app, checks, world } = shop;
    const before = { books: await roundsSentBy(shop, books), maps: await roundsSentBy(shop, maps) };
    expect([before.books.length, before.maps.length]).toEqual([1, 1]);
    wait.end(shop);

    const held = Promise.withResolvers<void>();
    checks.beforeAnswer = (commit) =>
      world.memory.repository.filesOf(commit).has(`src/${books}.ts`) ? held.promise : undefined;
    checks.onJobs = tellOneJobWaitsBehindRunning;
    shop.clock.advance(wait.ms);
    const working = runUntilIdle(app);
    await letWorkOfSeveralStreamsSettle();
    expect(streamsOffered(world)).toEqual([books]);
    checks.onJobs = () => NO_JOB_WAITS;
    held.resolve();
    await working;
    expect(streamsOffered(world)).toEqual([books]);

    await workAfter(shop, ROUND_LOOK_INTERVAL_MS);
    expect((await statusOf(app, maps)).status).toBe("merged");
    for (const stream of [books, maps]) {
      const [first, second] = await roundsSentBy(shop, stream);
      expect(second).toBeDefined();
      expect(second).not.toBe(first);
    }
    expect(await countRefusals(app, books, maps)).toEqual([0, 0]);
  });

  it("take their turns too when the trunk was mended before the forge refused them", async () => {
    const shop = openShop(shopWhoseTrunkBreaks({ policy: ORDERED }));
    const { app, checks, world } = shop;
    const { repository } = world.memory;
    breakTrunk(world);
    await askForWork(app, prices);
    const [refused, judgedAnew] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    checks.beforeAnswer = (commit) =>
      repository.filesOf(commit).get(BUILD) === BROKEN ? refused.promise : judgedAnew.promise;
    for (const stream of [books, maps]) await plan(app, stream, oneStep);
    const working = runUntilIdle(app);
    await letWorkOfSeveralStreamsSettle();
    world.log.splice(0);
    mendTrunk(shop);
    checks.onJobs = tellOneJobWaitsBehindRunning;
    refused.resolve();
    await letWorkOfSeveralStreamsSettle();
    expect(streamsOffered(world)).toEqual([books]);
    expect(await countRefusals(app, books, maps)).toEqual([0, 0]);

    checks.onJobs = () => NO_JOB_WAITS;
    judgedAnew.resolve();
    await working;
    await workAfter(shop, ROUND_LOOK_INTERVAL_MS);
    expect(streamsOffered(world).slice(0, 2)).toEqual([books, maps]);
    expect(await roundsSentBy(shop, maps)).toHaveLength(2);
  });

  it.each([
    { does: "come back from that check", policy: ORDERED, timesBack: 1 },
    { does: "go on as before without the key", policy: UNORDERED, timesBack: 0 },
  ])("$does when the trunk was mended before the forge refused them", async ({ policy, timesBack }) => {
    const shop = openShop(shopWhoseTrunkBreaks({ policy }));
    const { app, checks, world, project } = shop;
    breakTrunk(world);
    await askForWork(app, prices);
    let isMended = false;
    checks.beforeAnswer = (commit) => {
      if (isMended || !world.memory.repository.filesOf(commit).has(`src/${books}.ts`)) return;
      isMended = true;
      mendTrunk(shop);
    };
    await askForWork(app, books);
    expect((await statusOf(app, books)).status).toBe("merged");
    const origin = { organization: project.organization, project: project.id };
    const kept = await app.store.transaction((tx) => tx.checksOnTrunkOf(origin));
    expect(kept.map(({ returned }) => returned.length)).toEqual([timesBack]);
  });

  it("go on at once, as the same round, when the stream refused so is entering the trunk", async () => {
    const shop = openShop(shopWhoseTrunkBreaks({ policy: ORDERED }));
    const { app, checks, world } = shop;
    const { repository } = world.memory;
    const passed = Promise.withResolvers<void>();
    let judgedOfBooks = 0;
    checks.beforeAnswer = (commit) => {
      if (!repository.filesOf(commit).has(`src/${books}.ts`)) return undefined;
      judgedOfBooks += 1;
      if (judgedOfBooks === 1) breakTrunk(world);
      if (judgedOfBooks === 2) mendTrunk(shop);
      return judgedOfBooks === 1 ? passed.promise : undefined;
    };
    for (const stream of [books, prices]) await plan(app, stream, oneStep);
    const working = runUntilIdle(app);
    await letWorkOfSeveralStreamsSettle();
    expect((await statusOf(app, prices)).status).toBe("parked");
    passed.resolve();
    await working;
    expect((await statusOf(app, books)).status).toBe("merged");
    const [ofChange, onBroken, onMended] = await roundsSentBy(shop, books);
    expect(onBroken).not.toBe(ofChange);
    expect(onMended).toBe(onBroken);
  });
});
