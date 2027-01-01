import { PolicySchema, type StreamId } from "@boros/kernel";
import { expect, it } from "vitest";
import { ROUND_LOOK_INTERVAL_MS } from "../sending/line-of-rounds.ts";
import { runUntilIdle } from "../service/run.ts";
import { handNews } from "../testing/beside-lasting-run.ts";
import { first, second, third } from "../testing/entry-line.ts";
import type { TestApplication } from "../testing/fakes.ts";
import { REFUSED_OVER_ONE_LINE, SHORT_MENDS_LET_IN } from "../testing/owed-rounds.ts";
import { TEST_POLICY } from "../testing/projects.ts";
import {
  BROKEN,
  BUILD,
  books,
  breakTrunk,
  openShop,
  prices,
  shopWhoseTrunkBreaks,
} from "../testing/red-trunk.ts";
import { historyOf, oneStep, plan, statusOf } from "../testing/requests.ts";
import { lastRoundAskedBy, roundsAskedBy, streamsWaiting } from "../testing/rounds-asked.ts";
import {
  letWorkOfSeveralStreamsSettle,
  partsOfShopInOrder,
  type ServedShop,
  serveShopInOrder,
} from "../testing/rounds-in-line.ts";
import { policyWithGates, sendingsRecordedIn } from "../testing/rounds-recorded.ts";
import { mendWithTestsAlone, PROJECT_WITH_SHORT_MENDS } from "../testing/short-mends.ts";

const POLICY = policyWithGates(
  { sendChecksInOrder: true },
  { ...SHORT_MENDS_LET_IN, effectTries: TEST_POLICY.effectTries },
);
const LOOKS_UNTIL_NEXT_TRY_IS_NEAR = 3;

const sendingsOf = async (app: TestApplication, stream: StreamId) =>
  sendingsRecordedIn(await historyOf(app, stream));

async function openWithSecondHoldingThird(): Promise<ServedShop> {
  const parts = partsOfShopInOrder({ policy: POLICY, project: PROJECT_WITH_SHORT_MENDS });
  mendWithTestsAlone(parts.world);
  const shop = serveShopInOrder(parts);
  shop.checks.jobsOf.set(first, "no_job_waits").set(second, "job_waits");
  for (const stream of [first, second, third]) await shop.ask(stream);
  expect(shop.sent()).toEqual([first, second]);
  return shop;
}

async function haveFirstOweItsRound(shop: ServedShop): Promise<void> {
  shop.checks.answerLastRoundOf(first, REFUSED_OVER_ONE_LINE);
  await shop.lookAgain();
  expect(await statusOf(shop.app, first)).toMatchObject({ status: "checking", oncePassed: "trunk" });
  expect(await lastRoundAskedBy(shop.app, first)).toMatchObject({ purpose: "change", roundOwed: true });
}

it("the round that a stream owes before the trunk is sent at once though a job waits, and asks the forge nothing", async () => {
  const shop = await openWithSecondHoldingThird();
  const asked = shop.checks.askedForJobs.length;
  await haveFirstOweItsRound(shop);
  expect(shop.sent()).toEqual([first, second, first]);
  expect(shop.checks.askedForJobs).toHaveLength(asked);
  expect(await sendingsOf(shop.app, first)).toHaveLength(2);
  expect(await streamsWaiting(shop.app)).toEqual([third]);

  shop.checks.answerLastRoundOf(first);
  await shop.lookAgain();
  expect((await statusOf(shop.app, first)).status).toBe("merged");
});

it("the round that a stream owes before the trunk never stands in the line of rounds, also when its next try is near", async () => {
  const shop = await openWithSecondHoldingThird();
  const { onTrunk } = shop.world;
  let triesFailed = 0;
  shop.world.onTrunk = async (project, stream, commit) => {
    const isOwed = (await roundsAskedBy(shop.app, stream)).some(({ roundOwed }) => roundOwed);
    if (!isOwed) return onTrunk(project, stream, commit);
    triesFailed += 1;
    throw new Error("The remote is away.");
  };
  await haveFirstOweItsRound(shop);
  for (let look = 0; look < LOOKS_UNTIL_NEXT_TRY_IS_NEAR; look++)
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
  expect(triesFailed).toBe(1);
  expect(await streamsWaiting(shop.app)).toEqual([third]);

  shop.checks.jobsOf.set(second, "no_job_waits");
  shop.world.onTrunk = onTrunk;
  await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
  await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
  expect(shop.sent().toSorted()).toEqual([first, first, second, third]);
});

it("the round that a stream owes before the trunk goes on at once, as the same round, when a trunk that was mended meanwhile refused it", async () => {
  const policy = PolicySchema.parse({ ...POLICY, maxAttemptsPerStep: 2, replan: { times: 0 } });
  const shop = openShop({ ...shopWhoseTrunkBreaks({ policy }), project: PROJECT_WITH_SHORT_MENDS });
  const { app, checks, world } = shop;
  mendWithTestsAlone(world);
  const { onChecks } = checks;
  const { onTrunk } = world;
  const { repository } = world.memory;
  const [news, refused] = [handNews(), Promise.withResolvers<void>()];
  world.onTrunk = async (project, stream, commit) => {
    const isOwed = (await roundsAskedBy(app, books)).some(({ roundOwed }) => roundOwed);
    if (isOwed && (await sendingsOf(app, books)).length === 1) breakTrunk(world);
    return onTrunk(project, stream, commit);
  };
  checks.beforeAnswer = async (commit) => {
    const isOfBooks = repository.filesOf(commit).has(`src/${books}.ts`);
    if (isOfBooks && repository.filesOf(commit).get(BUILD) === BROKEN) await refused.promise;
  };
  let isBooksRefused = false;
  checks.onChecks = (commit) => {
    if (isBooksRefused) return onChecks(commit);
    isBooksRefused = true;
    return REFUSED_OVER_ONE_LINE;
  };
  await plan(app, books, oneStep);
  const working = runUntilIdle(app, news.asked);
  await letWorkOfSeveralStreamsSettle();
  await plan(app, prices, oneStep);
  news.raise();
  await letWorkOfSeveralStreamsSettle();
  expect((await statusOf(app, prices)).status).toBe("parked");
  repository.land(BUILD, "works again\n");
  refused.resolve();
  await working;

  expect((await statusOf(app, books)).status).toBe("merged");
  const [ofChange, onBroken, onMended, ...others] = await sendingsOf(app, books);
  expect(onBroken?.round).not.toBe(ofChange?.round);
  expect(onMended?.round).toBe(onBroken?.round);
  expect(onMended?.commit).not.toBe(onBroken?.commit);
  expect(others).toEqual([]);
});
