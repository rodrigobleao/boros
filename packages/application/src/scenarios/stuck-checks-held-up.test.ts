import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { PROJECT_CHECKED_AFTER_EVERY_STEP, PROJECT_CHECKED_ONCE_WHOLE } from "../testing/checked-projects.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { first, kindsInLogOf, second, third } from "../testing/entry-line.ts";
import { TEST_POLICY, testApplication } from "../testing/fakes.ts";
import {
  FORGE_IS_AWAY,
  NEVER_STARTS,
  type PartsWithMachines,
  partsOfShopWithMachines,
  readWhatWasToldStuck,
  serveShopWithMachines,
} from "../testing/forge-with-machines.ts";
import { ABOUT_JOBS_ASKED } from "../testing/looks-at-jobs.ts";
import { ON_SHOP } from "../testing/orders-to-hold-back.ts";
import { liftPauseOn, pauseOn } from "../testing/pauses-given.ts";
import { statusOf, tell } from "../testing/requests.ts";
import { countRoundsSentBy, ONE_PLACE_IN_ORDER } from "../testing/rounds-in-line.ts";
import { policyWithGates } from "../testing/rounds-recorded.ts";

const ONE_PLACE = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });

async function openWithJobThatNeverStarts(parts = partsOfShopWithMachines()) {
  parts.checks.jobsOfNextCommit.set(first, NEVER_STARTS);
  const shop = serveShopWithMachines(parts);
  await shop.ask(first);
  return shop;
}

const serveNextBoros = (parts: PartsWithMachines) =>
  serveShopWithMachines(parts, testApplication({ ...parts, ids: sequentialIds("next") }));

describe("a job that waits while nothing runs, when the work is held up", () => {
  it("is not told stuck while the forge cannot be read, and is at the third look after it answers", async () => {
    const shop = await openWithJobThatNeverStarts();
    await shop.letMinutesPass(1);
    shop.checks.isAway = true;
    await shop.letMinutesPass(1);
    shop.checks.isAway = false;
    const { readJobsOfCommit } = shop.checks;
    shop.checks.readJobsOfCommit = async () => {
      throw new Error(FORGE_IS_AWAY);
    };
    await shop.letMinutesPass(10);
    expect(await readWhatWasToldStuck(shop.app, first)).toEqual([]);
    expect(shop.checks.ranAgain).toEqual([]);
    expect(shop.troubles.lastToldOf(ABOUT_JOBS_ASKED)?.[0]).toContain(FORGE_IS_AWAY);

    shop.checks.readJobsOfCommit = readJobsOfCommit;
    await shop.letMinutesPass(2);
    expect(await readWhatWasToldStuck(shop.app, first)).toEqual([]);
    await shop.letMinutesPass(1);
    expect(await readWhatWasToldStuck(shop.app, first)).toHaveLength(1);
    expect(shop.troubles.lastToldOf(ABOUT_JOBS_ASKED)).toEqual([]);
  });

  it("is neither told stuck nor run again while its project is paused, and is once the pause is lifted", async () => {
    const shop = await openWithJobThatNeverStarts();
    await shop.letMinutesPass(1);
    await pauseOn(shop.app, ON_SHOP);
    await shop.letMinutesPass(10);
    expect(await readWhatWasToldStuck(shop.app, first)).toEqual([]);
    expect(shop.checks.ranAgain).toEqual([]);

    await liftPauseOn(shop.app, ON_SHOP);
    await shop.lookAgain();
    await shop.letMinutesPass(1);
    expect(await readWhatWasToldStuck(shop.app, first)).toHaveLength(1);
    expect(shop.checks.ranAgain).toEqual([`${first} verify`]);
  });

  it("is neither told stuck nor run again by a boros that closes, and is by the next one, which looks anew", async () => {
    const parts = partsOfShopWithMachines();
    const shop = await openWithJobThatNeverStarts(parts);
    await shop.letMinutesPass(1);
    shop.closing.beginClosing();
    await shop.letMinutesPass(5);
    expect(await readWhatWasToldStuck(shop.app, first)).toEqual([]);
    expect(parts.checks.ranAgain).toEqual([]);

    const next = serveNextBoros(parts);
    await next.letMinutesPass(2);
    expect(await readWhatWasToldStuck(next.app, first)).toEqual([]);
    await next.letMinutesPass(1);
    expect(await readWhatWasToldStuck(next.app, first)).toHaveLength(1);
  });

  it("is not run again once its stream was cancelled", async () => {
    const shop = await openWithJobThatNeverStarts();
    await shop.letMinutesPass(1);
    await tell(shop.app, first, { type: "CancelStream" });
    await shop.letMinutesPass(5);
    expect(await readWhatWasToldStuck(shop.app, first)).toEqual([]);
    expect(shop.checks.ranAgain).toEqual([]);
    expect(await statusOf(shop.app, first)).toMatchObject({ status: "parked", reason: "cancelled" });
  });
});

describe("a log written before a round could be told stuck", () => {
  it.each([
    { says: "that the round was sent", policy: ONE_PLACE_IN_ORDER, sentBefore: 1 },
    { says: "nothing of when the round was sent", policy: ONE_PLACE, sentBefore: 0 },
  ])(
    "is gone on from when it says $says: the job is told stuck and the next round is sent",
    async ({ policy, sentBefore }) => {
      const parts = partsOfShopWithMachines(policy);
      const older = await openWithJobThatNeverStarts(parts);
      expect(await countRoundsSentBy(older.app, first)).toBe(sentBefore);
      expect(older.sent()).toEqual([first]);
      older.closing.beginClosing();

      const shop = serveNextBoros({ ...parts, policy: ONE_PLACE_IN_ORDER });
      await shop.ask(second);
      await shop.letMinutesPass(3);
      expect(await countRoundsSentBy(shop.app, first)).toBe(1);
      expect(await readWhatWasToldStuck(shop.app, first)).toHaveLength(1);
      await shop.letMinutesPass(1);
      expect(shop.sent()).toContain(second);
    },
  );
});

describe("a job that is never started, with the order of the rounds off", () => {
  it.each([
    { key: "left out", policy: ONE_PLACE },
    { key: "false", policy: policyWithGates({ sendChecksInOrder: false }, ONE_PLACE) },
  ])("is asked about by no look, told nowhere and not run again when the key is $key", async ({ policy }) => {
    const shop = serveShopWithMachines(partsOfShopWithMachines(policy));
    shop.checks.jobsOfNextCommit.set(first, NEVER_STARTS);
    await shop.ask(first, second);
    await shop.letMinutesPass(200, 5);
    expect(new Set(shop.checks.questionsHandedIn)).toEqual(new Set([false]));
    expect(shop.checks.askedForJobs).toEqual([]);
    expect(shop.checks.ranAgain).toEqual([]);
    expect(await kindsInLogOf(shop.app, first)).toEqual([
      "StreamPlanned",
      "RunStarted",
      "RunSucceeded",
      "GatesPassed",
      "StepSealed",
      "ChecksAwaited",
    ]);
    expect((await statusOf(shop.app, second)).status).toBe("merged");
  });
});

describe("the question which jobs are stuck", () => {
  it.each([
    { purpose: "step", project: PROJECT_CHECKED_AFTER_EVERY_STEP, trunkMoves: false },
    { purpose: "change", project: PROJECT_CHECKED_ONCE_WHOLE, trunkMoves: false },
    { purpose: "integration", project: PROJECT_CHECKED_ONCE_WHOLE, trunkMoves: true },
  ])(
    "is asked of a round of the purpose $purpose, which is told stuck and run again",
    async ({ purpose, project, trunkMoves }) => {
      const shop = serveShopWithMachines(partsOfShopWithMachines(ONE_PLACE_IN_ORDER, project));
      shop.checks.jobsOfNextCommit.set(first, trunkMoves ? [{ name: "verify", does: "runs" }] : NEVER_STARTS);
      await shop.ask(first);
      if (trunkMoves) {
        shop.world.memory.repository.land("notes.txt", "from elsewhere\n");
        shop.checks.jobsOfNextCommit.set(first, NEVER_STARTS);
        shop.checks.letJobsOf(first, "ended");
      }
      await shop.letMinutesPass(4);
      expect(new Set(shop.checks.questionsHandedIn)).toEqual(new Set([true]));
      expect(await readWhatWasToldStuck(shop.app, first)).toMatchObject([
        { type: "ChecksToldStuck", purpose },
      ]);
      expect(shop.checks.ranAgain).toEqual([`${first} verify`]);
      await shop.ask(third);
      await shop.letMinutesPass(1);
      expect(shop.sent()).toContain(third);
    },
  );
});
