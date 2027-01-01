import { MS_PER_MINUTE, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { Closing, giveUpLongWaitsOnClosing } from "../agent/closing.ts";
import type { StoredEvent } from "../ports.ts";
import { ROUND_LOOK_INTERVAL_MS } from "../sending/line-of-rounds.ts";
import { first, further, second, third } from "../testing/entry-line.ts";
import { testApplication } from "../testing/fakes.ts";
import { ON_SHOP } from "../testing/orders-to-hold-back.ts";
import { liftPauseOn, pauseOn, readWhatPauseKeeps } from "../testing/pauses-given.ts";
import { historyOf, statusOf, tell } from "../testing/requests.ts";
import {
  giveCommand,
  recordLastRoundToldStuck,
  recordStuckRoundWentOn,
  roundsAskedBy,
  streamsWaiting,
} from "../testing/rounds-asked.ts";
import {
  ABOUT_JOBS,
  countRoundsSentBy,
  openWithFirstAtForge,
  partsOfShopInOrder,
  serveShopInOrder,
} from "../testing/rounds-in-line.ts";
import { StoreCountingReadingsOfProjectLog } from "../testing/store-counting-readings.ts";
import { sayUrgency } from "../testing/urgency.ts";

type Shop = Awaited<ReturnType<typeof openWithFirstAtForge>>;

async function holdAnswerThatNoJobWaits(shop: Shop) {
  const { checks, letTimePass, lookAgain } = shop;
  const held = Promise.withResolvers<void>();
  checks.jobsOf.set(first, "no_job_waits");
  checks.beforeJobsAreTold = () => held.promise;
  const asked = checks.askedForJobs.length;
  await letTimePass(ROUND_LOOK_INTERVAL_MS);
  expect(checks.streamsAskedForJobs().slice(asked)).toEqual([first]);
  expect(shop.sent()).toEqual([first]);
  return async () => {
    checks.beforeJobsAreTold = () => {};
    held.resolve();
    await lookAgain();
  };
}

function onceFilesAreCompared({ world }: Shop, compared: StreamId, act: () => unknown): void {
  const { hasFilesPassedByRemoteChecks } = world;
  world.hasFilesPassedByRemoteChecks = async (project, stream, commit) => {
    if (stream === compared) {
      world.hasFilesPassedByRemoteChecks = hasFilesPassedByRemoteChecks;
      await act();
    }
    return hasFilesPassedByRemoteChecks(project, stream, commit);
  };
}

function partsThatMayClose() {
  const [parts, closing] = [partsOfShopInOrder(), new Closing()];
  const open = testApplication(parts);
  const { checks } = giveUpLongWaitsOnClosing(open, closing);
  return { parts, closing, app: { ...open, closing, checks } };
}

async function expectSecondNeitherSentNorCounted(shop: Shop, before: readonly StoredEvent[]) {
  expect(shop.sent()).toEqual([first]);
  expect(await historyOf(shop.app, second)).toStrictEqual(before);
  expect((await readWhatPauseKeeps(shop.app)).failures).toEqual([0, 0, 0]);
  expect(shop.troubles.lastToldOf(ABOUT_JOBS)).toEqual([]);
}

describe("the first round of the line, when the work is told to stop before the round is sent", () => {
  it("is not sent by a boros that closes while the forge is asked, and is by the next one", async () => {
    const { parts, closing, app } = partsThatMayClose();
    const shop = await openWithFirstAtForge(parts, app);
    const before = await historyOf(app, second);
    const answer = await holdAnswerThatNoJobWaits(shop);
    closing.beginClosing();
    await answer();
    await expectSecondNeitherSentNorCounted(shop, before);

    const next = serveShopInOrder(parts);
    await next.lookAgain();
    expect(next.sent()).toContain(second);
  });

  it("is not sent by a boros that begins to close once the forge answered", async () => {
    const { parts, closing, app } = partsThatMayClose();
    const shop = await openWithFirstAtForge(parts, app);
    const before = await historyOf(app, second);
    onceFilesAreCompared(shop, second, () => closing.beginClosing());
    shop.checks.jobsOf.set(first, "no_job_waits");
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    await expectSecondNeitherSentNorCounted(shop, before);
  });

  it("is not sent once its project is paused while the forge is asked, and is when the pause is lifted", async () => {
    const shop = await openWithFirstAtForge();
    const before = await historyOf(shop.app, second);
    const answer = await holdAnswerThatNoJobWaits(shop);
    await pauseOn(shop.app, ON_SHOP);
    await answer();
    await shop.letTimePass(MS_PER_MINUTE);
    await expectSecondNeitherSentNorCounted(shop, before);

    await liftPauseOn(shop.app, ON_SHOP);
    await shop.lookAgain();
    expect(shop.sent()).toContain(second);
  });

  it("is not sent as though the forge gave no answer when the pause that gave the question up is over soon after", async () => {
    const shop = await openWithFirstAtForge();
    const before = await historyOf(shop.app, second);
    const answer = await holdAnswerThatNoJobWaits(shop);
    shop.checks.jobsOf.set(first, "job_waits");
    await pauseOn(shop.app, ON_SHOP);
    let liftedBeforeSending = false;
    onceFilesAreCompared(shop, second, async () => {
      liftedBeforeSending = true;
      await liftPauseOn(shop.app, ON_SHOP);
    });
    await answer();
    await expectSecondNeitherSentNorCounted(shop, before);
    expect(liftedBeforeSending).toBe(false);

    await liftPauseOn(shop.app, ON_SHOP);
    await shop.lookAgain();
    expect(shop.sent()).toEqual([first]);
  });

  it("is not sent once its project is paused after the forge answered", async () => {
    const shop = await openWithFirstAtForge();
    const before = await historyOf(shop.app, second);
    onceFilesAreCompared(shop, second, () => pauseOn(shop.app, ON_SHOP));
    shop.checks.jobsOf.set(first, "no_job_waits");
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    await expectSecondNeitherSentNorCounted(shop, before);
  });
});

describe("the first round of the line, when something changes while the forge is asked", () => {
  it.each([
    { entry: "is still at the forge", hasEnded: false },
    { entry: "was sent and ended meanwhile", hasEnded: true },
  ])("waits for a new answer when a round that enters the trunk $entry", async ({ hasEnded }) => {
    const shop = await openWithFirstAtForge();
    const answer = await holdAnswerThatNoJobWaits(shop);
    shop.world.memory.repository.land("notes.txt", "from elsewhere\n");
    shop.checks.answerLastRoundOf(first);
    await shop.lookAgain();
    expect(shop.sent()).toEqual([first, first]);
    if (hasEnded) shop.checks.answerLastRoundOf(first);
    await shop.lookAgain();
    expect((await statusOf(shop.app, first)).status).toBe(hasEnded ? "merged" : "reverifying");

    await answer();
    expect(shop.sent()).toEqual([first, first]);
    expect(await countRoundsSentBy(shop.app, second)).toBe(0);
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(shop.sent()).toEqual([first, first, second]);
  });

  it("is not sent when a round told stuck, which the forge was not asked about, went on meanwhile", async () => {
    const shop = await openWithFirstAtForge();
    await recordLastRoundToldStuck(shop.app, first);
    onceFilesAreCompared(shop, second, () => recordStuckRoundWentOn(shop.app, first));
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(shop.sent()).toEqual([first]);
    expect(await countRoundsSentBy(shop.app, second)).toBe(0);
    shop.checks.jobsOf.set(first, "no_job_waits");
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(shop.sent()).toEqual([first, second]);
  });

  it("is sent on that answer though another stream was asked meanwhile, and only what came since is read", async () => {
    const store = new StoreCountingReadingsOfProjectLog();
    const shop = await openWithFirstAtForge({ ...partsOfShopInOrder(), store });
    const answer = await holdAnswerThatNoJobWaits(shop);
    const lastCursor = () => store.transaction((tx) => tx.lastCursor());
    const askedAt = await lastCursor();
    await shop.ask(further);
    const answeredAt = await lastCursor();
    expect(answeredAt).toBeGreaterThan(askedAt);
    await answer();
    expect(shop.sent()).toEqual([first, second]);
    expect(store.readings.at(-1)).toEqual({ after: askedAt, limit: answeredAt });
  });

  it("lets a stream that became urgent meanwhile go before it", async () => {
    const shop = await openWithFirstAtForge();
    const answer = await holdAnswerThatNoJobWaits(shop);
    await sayUrgency(shop.app, third, true);
    await answer();
    expect(shop.sent()).toEqual([first]);
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(shop.sent()).toEqual([first, third]);
  });

  it("is not sent when its stream was cancelled meanwhile, and its effect ends at once", async () => {
    const shop = await openWithFirstAtForge();
    const answer = await holdAnswerThatNoJobWaits(shop);
    await giveCommand(shop.app, second, { type: "CancelStream" });
    await answer();
    expect(await roundsAskedBy(shop.app, second)).toEqual([]);
    expect(await countRoundsSentBy(shop.app, second)).toBe(0);
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(shop.sent()).toEqual([first, third]);
  });
});

describe("the round of a stream entering the trunk, when it is no longer wanted", () => {
  it("is not sent when its stream was cancelled while its files were compared, and its effect ends at once", async () => {
    const shop = await openWithFirstAtForge();
    shop.world.memory.repository.land("notes.txt", "from elsewhere\n");
    shop.checks.answerLastRoundOf(first);
    const statusesWhenCancelled: string[] = [];
    onceFilesAreCompared(shop, first, async () => {
      statusesWhenCancelled.push((await statusOf(shop.app, first)).status);
      await giveCommand(shop.app, first, { type: "CancelStream" });
    });
    await shop.lookAgain();
    expect(statusesWhenCancelled).toEqual(["reverifying"]);
    expect(await roundsAskedBy(shop.app, first)).toEqual([]);
    expect(await countRoundsSentBy(shop.app, first)).toBe(1);
  });
});

describe("the first round of the line, when it cannot go on", () => {
  it("does not stop the ones behind it when its stream was taken up again while its old round is at the forge", async () => {
    const shop = serveShopInOrder(partsOfShopInOrder());
    shop.checks.jobsOf.set(first, "no_job_waits").set(second, "job_waits");
    await shop.ask(first, second);
    expect(shop.sent()).toEqual([first, second]);
    await tell(shop.app, first, { type: "CancelStream" });
    await tell(shop.app, first, { type: "ResumeStream" });
    await shop.lookAgain();
    await shop.ask(third);
    expect(await streamsWaiting(shop.app)).toEqual([first, third]);

    shop.checks.jobsOf.set(second, "no_job_waits");
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(shop.sent()).toEqual([first, second, first]);
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(shop.sent()).toEqual([first, second, first, third]);
    shop.checks.answerQuestion(0);
    await shop.lookAgain();
    expect((await statusOf(shop.app, first)).status).toBe("checking");
  });

  it("does not stop the ones behind it when its tries fail, and is given up after three", async () => {
    const shop = await openWithFirstAtForge();
    const { onTrunk } = shop.world;
    const triesAt: number[] = [];
    shop.world.onTrunk = async (project, stream, commit) => {
      if (stream !== second) return onTrunk(project, stream, commit);
      triesAt.push(shop.clock.now());
      throw new Error("The remote is away.");
    };
    await shop.ask(further);
    shop.checks.jobsOf.set(first, "no_job_waits");
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(triesAt).toHaveLength(1);
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(shop.sent()).toEqual([first, third, further]);
    expect(await streamsWaiting(shop.app)).toEqual([]);

    for (let ms = 0; ms < 3 * MS_PER_MINUTE; ms += ROUND_LOOK_INTERVAL_MS)
      await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
    expect(triesAt.map((triedAt) => triedAt - (triesAt[0] ?? 0))).toEqual([
      0,
      MS_PER_MINUTE,
      3 * MS_PER_MINUTE,
    ]);
    expect(await statusOf(shop.app, second)).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect(await countRoundsSentBy(shop.app, second)).toBe(0);
  });
});
