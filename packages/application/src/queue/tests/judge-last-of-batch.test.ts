import { MAX_GATE_DETAIL_CHARS, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { PROJECT_WITH_ENTRY_GATE } from "../../testing/entry-gates.ts";
import { entriesInOrder, first, kindsInLogOf, second, third } from "../../testing/entry-line.ts";
import { directoryOf, TEST_PROJECT, type TestApplication } from "../../testing/fakes.ts";
import { readWhatWasToldStuck } from "../../testing/forge-with-machines.ts";
import { letBatchBeJudged, PROJECT_WITH_UNHELD_GATE_ALONE } from "../../testing/judged-batch.ts";
import { jobsWait } from "../../testing/looks-at-jobs.ts";
import { keepTrunkFromBeingRead, readStanding, THREE } from "../../testing/put-in-batch.ts";
import { historyOf, statusOf, tell } from "../../testing/requests.ts";
import { SENDS_IN_ORDER, sendingsRecordedIn } from "../../testing/rounds-recorded.ts";

const PASSED_TOGETHER = { stage: "entering", standing: THREE } as const;
const PAIR: readonly StreamId[] = [first, second];
const TRIES_BEFORE_IT_IS_GIVEN_UP = 3;

async function readPassesOf(app: TestApplication, stream: StreamId, commit: string) {
  const bodies = (await historyOf(app, stream)).map(({ body }) => body);
  return bodies.flatMap((body) =>
    body.type === "GatesPassed" && body.commit === commit ? [[body.purpose, body.remote]] : [],
  );
}

describe("the last of the streams that enter together", () => {
  it("is asked about once at the remote and then once by the unheld gates, for all, and nothing enters", async () => {
    const shop = await letBatchBeJudged(THREE);
    const { app, checks, judgements, judgedBefore } = shop;
    const { memory } = app.world;
    const [trunk, offers] = [app.world.trunk, [first, second].map((id) => memory.offered(id))];
    await shop.goOn();

    const head = memory.headOf(third);
    expect(judgements).toEqual([
      { asked: "remote", holds: THREE },
      { asked: "unheld gates", holds: THREE },
    ]);
    expect(checks.judged.slice(judgedBefore)).toEqual([head]);
    expect(await readPassesOf(app, third, head)).toEqual([
      ["integration", true],
      ["entry", undefined],
    ]);
    expect([first, second].map((id) => memory.offered(id))).toEqual(offers);
    expect(await readStanding(app)).toMatchObject(PASSED_TOGETHER);
    expect({ trunk: app.world.trunk, entered: entriesInOrder(app) }).toEqual({ trunk, entered: [] });
    expect((await statusOf(app, third)).status).toBe("integrating");
  });

  it.each([
    { where: "neither", project: TEST_PROJECT, asked: [] },
    { where: "the unheld gates alone", project: PROJECT_WITH_UNHELD_GATE_ALONE, asked: ["unheld gates"] },
    { where: "the remote alone", project: PROJECT_CHECKED_ONCE_WHOLE, asked: ["remote"] },
  ])("is judged by what the project has, $where, before the batch passed", async ({ project, asked }) => {
    const shop = await letBatchBeJudged(THREE, { project });
    await shop.goOn();
    expect(shop.judgements).toEqual(asked.map((each) => ({ asked: each, holds: THREE })));
    expect(await readStanding(shop.app)).toMatchObject(PASSED_TOGETHER);
  });

  it("needs no round of a remote that the project left while the batch waited", async () => {
    const shop = await letBatchBeJudged(PAIR, { project: PROJECT_CHECKED_ONCE_WHOLE });
    const readTrunkAgain = keepTrunkFromBeingRead(shop.app);
    await shop.goOn();
    readTrunkAgain();
    await shop.goOn({ ...shop.app, projects: directoryOf(TEST_PROJECT) });
    expect(shop.judgements).toEqual([]);
    expect(await readStanding(shop.app)).toMatchObject({ stage: "entering", standing: PAIR });
  });

  it("owes a new round, about a new commit with its files, when no pass of them is kept", async () => {
    const shop = await letBatchBeJudged(PAIR);
    const { app, checks, judgedBefore } = shop;
    const { world } = app;
    const { keepFilesPassedByRemoteChecks } = world;
    world.keepFilesPassedByRemoteChecks = async () => {
      Object.assign(world, { keepFilesPassedByRemoteChecks });
    };
    await shop.goOn();
    const [head, renewed, ...others] = checks.judged.slice(judgedBefore);
    expect(head).toBe(world.memory.headOf(second));
    if (head === undefined || renewed === undefined) throw new Error("It was not asked about twice.");
    expect(renewed).not.toBe(head);
    expect(world.memory.repository.holdSameFiles(head, renewed)).toBe(true);
    expect(others).toEqual([]);
    expect(await kindsInLogOf(app, second)).toContain("OwedRoundAwaited");
    expect(await readStanding(app)).toMatchObject({ stage: "entering", standing: PAIR });
  });

  it("has its round told as sent, and not that of any other, when the policy orders the rounds", async () => {
    const shop = await letBatchBeJudged(PAIR);
    const { app } = shop;
    const sentBefore = sendingsRecordedIn(await historyOf(app, first));
    await shop.goOn({ ...app, policy: SENDS_IN_ORDER });
    const head = app.world.memory.headOf(second);
    expect(sendingsRecordedIn(await historyOf(app, second)).at(-1)).toMatchObject({
      purpose: "integration",
      commit: head,
    });
    expect(sendingsRecordedIn(await historyOf(app, first))).toEqual(sentBefore);
    expect(await readStanding(app)).toMatchObject({ stage: "entering", standing: PAIR });
  });

  it("has the jobs of its round told stuck in its own log, when the policy orders the rounds", async () => {
    const shop = await letBatchBeJudged(PAIR);
    const { app, checks } = shop;
    const { judge } = checks;
    const calledStuck: unknown[] = [];
    checks.judge = async (...asked) => {
      calledStuck.push(await asked[4]?.(jobsWait("unit")));
      return judge.apply(checks, asked);
    };
    const tellStuckJobsNow = async () =>
      ({ kind: "seen", stuck: ["unit"], jobsWaiting: 2, jobsRunning: 0 }) as const;
    await shop.goOn({ ...app, policy: SENDS_IN_ORDER, looksAtJobs: { tellStuckJobsNow } });
    expect(calledStuck).toEqual([["unit"]]);
    const sent = sendingsRecordedIn(await historyOf(app, second)).at(-1);
    expect(await readWhatWasToldStuck(app, second)).toStrictEqual([
      { ...sent, type: "ChecksToldStuck", stuckJobs: ["name of unit"], jobsWaiting: 2, jobsRunning: 0 },
      { type: "StuckChecksWentOn", purpose: "integration", round: sent?.round },
    ]);
    expect(await readWhatWasToldStuck(app, first)).toEqual([]);
  });

  it("is not offered when it was cancelled right before its round was to be sent", async () => {
    const shop = await letBatchBeJudged(PAIR);
    const { app, checks, judgedBefore } = shop;
    const { world } = app;
    const { hasFilesPassedByRemoteChecks } = world;
    world.hasFilesPassedByRemoteChecks = async (...asked) => {
      if (asked[1] === second) await tell(app, second, { type: "CancelStream" });
      return hasFilesPassedByRemoteChecks(...asked);
    };
    const offered = world.memory.offered(second);
    await shop.goOn({ ...app, policy: SENDS_IN_ORDER });
    expect(world.memory.offered(second)).toBe(offered);
    expect(checks.judged).toHaveLength(judgedBefore);
    expect((await statusOf(app, second)).status).toBe("parked");
  });

  it("starts no unheld gate on a head that boros did not seal", async () => {
    const shop = await letBatchBeJudged(PAIR);
    const { app } = shop;
    const { putOwnCommitsOnTopOf } = app.world;
    app.world.putOwnCommitsOnTopOf = async (...order) => {
      const outcome = await putOwnCommitsOnTopOf(...order);
      return outcome.kind === "rebased" ? { kind: "rebased", head: outcome.head } : outcome;
    };
    for (let tried = 0; tried < TRIES_BEFORE_IT_IS_GIVEN_UP; tried += 1) await shop.goOn();
    expect(shop.judgements).toEqual([{ asked: "remote", holds: PAIR }]);
    expect(await statusOf(app, second)).toMatchObject({
      status: "parked",
      detail: expect.stringContaining("boros did not seal it"),
    });
  });
});

describe("a round about the last that judged nothing", () => {
  const COULD_NOT_RUN = { kind: "could_not_run", gate: "verify" } as const;
  const DID_NOT_JUDGE = "The checks at the remote did not judge the commit.";

  it.each([
    {
      how: "the checks at the remote could not run",
      tries: 1,
      answers: {
        remote: (holds: readonly StreamId[]) =>
          holds.includes(third)
            ? { ...COULD_NOT_RUN, detail: "x".repeat(MAX_GATE_DETAIL_CHARS + 1) }
            : ({ kind: "passed" } as const),
      },
      last: ["GatesCouldNotRun", "StreamParked"],
    },
    {
      how: "an unheld gate could not run",
      tries: 1,
      answers: {
        unheld: (holds: readonly StreamId[]) =>
          holds.includes(third)
            ? ({ kind: "ended_by_signal", exitCode: 137, printed: "no room" } as const)
            : ({ kind: "passed" } as const),
      },
      last: ["GatesCouldNotRun", "StreamParked"],
    },
    {
      how: "the remote was asked as often as today and did not judge",
      tries: TRIES_BEFORE_IT_IS_GIVEN_UP,
      answers: {
        remote: (holds: readonly StreamId[]) => {
          if (holds.includes(third)) throw new Error(DID_NOT_JUDGE);
          return { kind: "passed" } as const;
        },
      },
      last: ["StreamParked"],
    },
  ])(
    "parks that one alone, and the others are judged without it, when $how",
    async ({ tries, answers, last }) => {
      const shop = await letBatchBeJudged(THREE, { project: PROJECT_WITH_ENTRY_GATE }, answers);
      const { app } = shop;
      for (let tried = 0; tried < tries; tried += 1) await shop.goOn();
      expect((await kindsInLogOf(app, third)).slice(-last.length)).toEqual(last);
      for (const id of PAIR) {
        expect(await statusOf(app, id)).toMatchObject({ attempt: 1 });
        expect(await kindsInLogOf(app, id)).not.toContain("GatesFailed");
      }
      const { stage, standing } = await readStanding(app);
      expect({ stage, standing: standing.toSorted() }).toEqual({ stage: "entering", standing: PAIR });
    },
  );
});
