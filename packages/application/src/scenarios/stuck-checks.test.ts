import { describe, expect, it } from "vitest";
import { first, kindsInLogOf, second, third } from "../testing/entry-line.ts";
import {
  NEVER_STARTS,
  readWhatWasToldStuck,
  type ShopWithMachines,
  serveShopWithMachines,
} from "../testing/forge-with-machines.ts";
import { jobsRun } from "../testing/looks-at-jobs.ts";
import { historyOf, statusOf } from "../testing/requests.ts";
import { sendingsRecordedIn } from "../testing/rounds-recorded.ts";

const MINUTES_UNTIL_TOLD = 2;
const MINUTES_IN_FIVE_HOURS = 300;

async function openWithJobThatNeverStarts(): Promise<ShopWithMachines> {
  const shop = serveShopWithMachines();
  shop.checks.jobsOfNextCommit.set(first, NEVER_STARTS);
  await shop.ask(first, second, third);
  expect(shop.sent()).toEqual([first]);
  return shop;
}

async function expectMergedWithNoAttemptSpent({ app }: ShopWithMachines): Promise<void> {
  expect((await statusOf(app, first)).status).toBe("merged");
  const kinds = await kindsInLogOf(app, first);
  expect(kinds.filter((kind) => kind === "RunStarted")).toHaveLength(1);
  for (const kind of ["GatesFailed", "GatesAskedAgain", "GatesCouldNotRun", "StreamParked"])
    expect(kinds).not.toContain(kind);
}

describe("a job that waits behind jobs that run, with the order of the rounds on", () => {
  it("is not told stuck in hours, and holds the line, until nothing runs at three looks in a row", async () => {
    const shop = serveShopWithMachines();
    shop.checks.jobsOfNextCommit.set(first, [
      { name: "unit", does: "runs" },
      { name: "verify", does: "waits" },
    ]);
    await shop.ask(first, second, third);
    await shop.letMinutesPass(MINUTES_IN_FIVE_HOURS, 5);
    expect(await readWhatWasToldStuck(shop.app, first)).toEqual([]);
    expect(shop.checks.ranAgain).toEqual([]);
    expect(shop.sent()).toEqual([first]);

    shop.checks.letJobsOf(first, "ended", "unit");
    await shop.letMinutesPass(MINUTES_UNTIL_TOLD);
    expect(await readWhatWasToldStuck(shop.app, first)).toEqual([]);
    expect(shop.sent()).toEqual([first]);
    await shop.letMinutesPass(1);
    expect(await readWhatWasToldStuck(shop.app, first)).toMatchObject([{ type: "ChecksToldStuck" }]);
  });

  it("is not told stuck while a job of the trunk that boros reads runs, and is at the third look after it ended", async () => {
    const shop = serveShopWithMachines();
    const { checks } = shop;
    const trunkRead = Promise.withResolvers<{ readonly kind: "passed" }>();
    const { readJobsOfCommit } = checks;
    checks.judgeTrunk = () => trunkRead.promise;
    checks.readJobsOfCommit = async (project, commit) =>
      commit === shop.world.trunk ? jobsRun(1) : readJobsOfCommit.call(checks, project, commit);
    const { onRun } = shop.world;
    shop.world.onRun = (request) => {
      shop.world.onRun = onRun;
      shop.world.memory.repository.land("notes.txt", "from elsewhere\n");
      return onRun(request);
    };
    await shop.ask(second);
    expect((await statusOf(shop.app, second)).status).toBe("merged");
    const sent = sendingsRecordedIn(await historyOf(shop.app, second));
    expect(sent.map(({ commit }) => commit)).not.toContain(shop.world.trunk);
    checks.jobsOfNextCommit.set(first, NEVER_STARTS);
    await shop.ask(first);
    await shop.letMinutesPass(10);
    expect(shop.sent()).toContain(first);
    expect(await readWhatWasToldStuck(shop.app, first)).toEqual([]);

    checks.readJobsOfCommit = readJobsOfCommit;
    trunkRead.resolve({ kind: "passed" });
    await shop.letMinutesPass(MINUTES_UNTIL_TOLD + 1);
    expect(await readWhatWasToldStuck(shop.app, first)).toHaveLength(1);
  });
});

describe("a job that is never started while nothing runs, with the order of the rounds on", () => {
  it("is told stuck in the log before it is run again, and the next rounds are sent", async () => {
    const shop = await openWithJobThatNeverStarts();
    const inLogWhenRunAgain: string[][] = [];
    shop.checks.beforeJobRunsAgain = async () => {
      inLogWhenRunAgain.push((await readWhatWasToldStuck(shop.app, first)).map(({ type }) => type));
    };
    await shop.letMinutesPass(MINUTES_UNTIL_TOLD - 1);
    expect(await readWhatWasToldStuck(shop.app, first)).toEqual([]);
    await shop.letMinutesPass(1);
    const [sent] = sendingsRecordedIn(await historyOf(shop.app, first));
    expect(await readWhatWasToldStuck(shop.app, first)).toStrictEqual([
      {
        type: "ChecksToldStuck",
        purpose: "change",
        commit: sent?.commit,
        round: sent?.round,
        stuckJobs: ["verify"],
        jobsWaiting: 1,
        jobsRunning: 0,
      },
    ]);
    expect(inLogWhenRunAgain).toEqual([["ChecksToldStuck"]]);
    expect(shop.checks.ranAgain).toEqual([`${first} verify`]);

    await shop.letMinutesPass(2);
    expect(shop.sent().slice(0, 3)).toEqual([first, second, third]);
    for (const stream of [second, third]) {
      expect((await statusOf(shop.app, stream)).status).toBe("merged");
      expect(await readWhatWasToldStuck(shop.app, stream)).toEqual([]);
    }
  });

  it("goes on once its new run is started, which is said once, and its stream enters the trunk with no attempt spent", async () => {
    const shop = await openWithJobThatNeverStarts();
    shop.checks.newRunDoes = "runs";
    await shop.letMinutesPass(MINUTES_UNTIL_TOLD + 3);
    const [told, ...after] = await readWhatWasToldStuck(shop.app, first);
    expect(after).toStrictEqual([{ type: "StuckChecksWentOn", purpose: "change", round: told?.round }]);
    shop.checks.letJobsOf(first, "ended");
    await shop.letMinutesPass(2);
    expect(await readWhatWasToldStuck(shop.app, first)).toHaveLength(2);
    expect(shop.checks.ranAgain).toHaveLength(1);
    await expectMergedWithNoAttemptSpent(shop);
  });

  it("is told once while its new runs are stuck too, is run again within the reruns, and stops its stream alone", async () => {
    const shop = await openWithJobThatNeverStarts();
    await shop.letMinutesPass(20);
    expect(await readWhatWasToldStuck(shop.app, first)).toHaveLength(1);
    expect(shop.checks.ranAgain).toEqual([`${first} verify`, `${first} verify`]);
    const stopped = await statusOf(shop.app, first);
    expect(stopped).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect(stopped).toHaveProperty("detail", expect.stringContaining("the check verify was stuck"));
    for (const stream of [second, third]) expect((await statusOf(shop.app, stream)).status).toBe("merged");
  });
});

describe("a stuck job that the forge will not run again", () => {
  it("stops its stream after the three tries of a check that could not run, and no other stream", async () => {
    const shop = await openWithJobThatNeverStarts();
    let timesAsked = 0;
    shop.checks.whyNoJobRunsAgain = "It may not be run again.";
    shop.checks.beforeJobRunsAgain = async () => {
      timesAsked += 1;
    };
    await shop.letMinutesPass(MINUTES_UNTIL_TOLD);
    expect(timesAsked).toBe(1);
    expect((await statusOf(shop.app, first)).status).toBe("checking");
    await shop.letMinutesPass(6);
    expect(timesAsked).toBe(3);
    expect(shop.checks.ranAgain).toEqual([]);
    expect(await readWhatWasToldStuck(shop.app, first)).toHaveLength(1);
    const stopped = await statusOf(shop.app, first);
    expect(stopped).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect(stopped).toHaveProperty("detail", expect.stringContaining("It may not be run again."));
    for (const stream of [second, third]) expect((await statusOf(shop.app, stream)).status).toBe("merged");
  });
});

describe("two stuck jobs", () => {
  it("are told in one event when they are of one round, and one that gets stuck later is told too", async () => {
    const shop = serveShopWithMachines();
    const waits = (name: string) => ({ name, does: "waits" }) as const;
    shop.checks.jobsOfNextCommit.set(first, [waits("audit"), waits("verify")]);
    await shop.ask(first);
    await shop.letMinutesPass(MINUTES_UNTIL_TOLD);
    expect(await readWhatWasToldStuck(shop.app, first)).toMatchObject([
      { stuckJobs: ["audit", "verify"], jobsWaiting: 2, jobsRunning: 0 },
    ]);
    expect(shop.checks.ranAgain).toEqual([`${first} audit`]);

    shop.checks.letJobsOf(first, "ended", "audit");
    await shop.letMinutesPass(2);
    expect(await readWhatWasToldStuck(shop.app, first)).toMatchObject([
      { stuckJobs: ["audit", "verify"] },
      { type: "StuckChecksWentOn" },
      { type: "ChecksToldStuck", stuckJobs: ["verify"], jobsWaiting: 1, jobsRunning: 0 },
    ]);
    expect(shop.checks.ranAgain).toEqual([`${first} audit`, `${first} verify`]);
  });

  it("of two rounds are each told in the log of its own stream, and neither holds the third", async () => {
    const shop = serveShopWithMachines();
    shop.checks.jobsOfNextCommit.set(first, NEVER_STARTS).set(second, NEVER_STARTS);
    await shop.ask(first, second, third);
    await shop.letMinutesPass(MINUTES_UNTIL_TOLD + 1);
    expect(shop.sent()).toEqual([first, second]);
    await shop.letMinutesPass(4);
    for (const stream of [first, second])
      expect(await readWhatWasToldStuck(shop.app, stream)).toMatchObject([{ stuckJobs: ["verify"] }]);
    expect(await readWhatWasToldStuck(shop.app, second)).toMatchObject([{ jobsWaiting: 2 }]);
    expect(shop.sent()).toContain(third);
    expect((await statusOf(shop.app, third)).status).toBe("merged");
  });
});
