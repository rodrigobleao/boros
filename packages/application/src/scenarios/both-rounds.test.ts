import { type CommitId, MS_PER_SECOND } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  type BothRoundsBench,
  LAST_GATE_REFUSES,
  PROJECT_WHOSE_LAST_GATE_MAY_DOUBT,
  REMOTE_REFUSES,
  workUntilRemoteIsAsked,
} from "../testing/both-rounds-by-hand.ts";
import { ROOMY_BYTES } from "../testing/disk.ts";
import { commitBesideBoros, READ_BY_A_REVIEWER } from "../testing/entry-gates.ts";
import { kindsInLogOf } from "../testing/entry-line.ts";
import { TEST_POLICY, type TestApplication } from "../testing/fakes.ts";
import { namesOfGatesIn } from "../testing/rehearsals.ts";
import { letWorkSettle, statusOf, stream, tell, until } from "../testing/requests.ts";

const PAUSE_MS = TEST_POLICY.effectTries.firstPauseSeconds * MS_PER_SECOND;
const WITH_PAUSES = { ...READ_BY_A_REVIEWER, effectTries: TEST_POLICY.effectTries };

const WITH_FLOOR = { ...READ_BY_A_REVIEWER, disk: { floorGigabytes: 1 } };

const filesOf = ({ world }: TestApplication, commit: CommitId | undefined) =>
  commit && world.memory.repository.filesOf(commit);

describe("the checks at the remote and the unheld gates of one stream", () => {
  it.each([
    { first: "remote", second: "lastGates", between: { status: "proving" } },
    {
      first: "lastGates",
      second: "remote",
      between: { status: "reverifying", unheld: { hasPassed: true } },
    },
  ] as const)(
    "go on at once, and the stream enters when both passed: $first first",
    async ({ first, second, between }) => {
      const work = await workUntilRemoteIsAsked();
      const { app, remote, lastGates } = work;
      expect(await statusOf(app, stream)).toMatchObject({
        status: "reverifying",
        awaits: "checks",
        head: lastGates.askedAbout[0],
      });
      expect(lastGates.askedAbout).toHaveLength(1);
      expect(filesOf(app, remote.askedAbout[0])).toEqual(filesOf(app, lastGates.askedAbout[0]));

      work[first].answer(1);
      await letWorkSettle();
      expect(await statusOf(app, stream)).toMatchObject(between);
      expect(app.world.log).not.toContain("merge stream-1");

      work[second].answer(1);
      await work.working;
      expect((await statusOf(app, stream)).status).toBe("merged");
      expect(app.world.trunk).toBe(lastGates.askedAbout[0]);
      expect([remote.askedAbout.length, lastGates.askedAbout.length]).toEqual([1, 1]);
      expect(app.world.stopped).toEqual([]);
    },
  );

  it.each([
    { doubted: "remote", other: "lastGates", refusal: REMOTE_REFUSES },
    { doubted: "lastGates", other: "remote", refusal: LAST_GATE_REFUSES },
  ] as const)(
    "are asked again apart after a doubt: $doubted twice, $other once",
    async ({ doubted, other, refusal }) => {
      const work = await workUntilRemoteIsAsked({ project: PROJECT_WHOSE_LAST_GATE_MAY_DOUBT });
      work[doubted].answer(1, refusal);
      await work[doubted].untilAsked(2);
      await letWorkSettle();
      expect(work[other].askedAbout).toHaveLength(1);

      work[other].answer(1);
      await letWorkSettle();
      work[doubted].answer(2);
      await work.working;
      expect((await statusOf(work.app, stream)).status).toBe("merged");
      expect([work[doubted].askedAbout.length, work[other].askedAbout.length]).toEqual([2, 1]);
      expect(await kindsInLogOf(work.app, stream)).not.toContain("GatesFailed");
      expect(work.app.world.stopped).toEqual([]);
    },
  );

  it("are asked again also when the doubt came while the store was being read, with the other still under way", async () => {
    const { app, remote, lastGates, lookAgain, working } = await workUntilRemoteIsAsked({
      project: PROJECT_WHOSE_LAST_GATE_MAY_DOUBT,
    });
    lastGates.answer(1, LAST_GATE_REFUSES);
    await lookAgain();
    expect([remote.askedAbout.length, lastGates.askedAbout.length]).toEqual([1, 2]);
    lastGates.answer(2);
    remote.answer(1);
    await working;
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("have the forge asked about a new commit with the same files after a doubt of its own", async () => {
    const { app, remote, lastGates, working } = await workUntilRemoteIsAsked();
    remote.answer(1, REMOTE_REFUSES);
    await remote.untilAsked(2);
    const [refused, asked] = remote.askedAbout;
    expect(asked).not.toBe(refused);
    expect(filesOf(app, asked)).toEqual(filesOf(app, refused));
    remote.answer(2);
    lastGates.answer(1);
    await working;
  });

  it.each([
    { failing: "remote", other: "lastGates" },
    { failing: "lastGates", other: "remote" },
  ] as const)(
    "are tried again apart when $failing fails, after its pause, about the same commit",
    async ({ failing, other }) => {
      const work = await workUntilRemoteIsAsked({ policy: WITH_PAUSES });
      work[failing].fail(1);
      await letWorkSettle();
      await work.lookAgain();
      expect([work[failing].askedAbout.length, work[other].askedAbout.length]).toEqual([1, 1]);

      work.clock.advance(PAUSE_MS);
      await work.lookAgain();
      expect(work[failing].askedAbout).toHaveLength(2);
      expect(work[failing].askedAbout[1]).toBe(work[failing].askedAbout[0]);
      expect(work[other].askedAbout).toHaveLength(1);
      work[other].answer(1);
      work[failing].answer(2);
      await work.working;
      expect((await statusOf(work.app, stream)).status).toBe("merged");
    },
  );

  it("let the other side end and be recorded while one waits for the pause before its next try", async () => {
    const { app, remote, lastGates, clock, lookAgain, working } = await workUntilRemoteIsAsked({
      policy: WITH_PAUSES,
    });
    remote.fail(1);
    await letWorkSettle();
    lastGates.answer(1);
    await until(async () => {
      const state = await statusOf(app, stream);
      return state.status === "reverifying" && state.unheld?.hasPassed === true;
    });
    await working;
    clock.advance(PAUSE_MS);
    await lookAgain();
    expect(remote.askedAbout).toHaveLength(1);
  });

  it("wait both for the notice that an earlier stop left before them", async () => {
    const { app, remote, lastGates, lookAgain, working } = await workUntilRemoteIsAsked();
    const taken = Promise.withResolvers<void>();
    const announce = app.world.announce.bind(app.world);
    app.world.announce = async (...told) => {
      await taken.promise;
      await announce(...told);
    };
    await tell(app, stream, { type: "CancelStream" });
    remote.answer(1, REMOTE_REFUSES);
    await lookAgain();
    await tell(app, stream, { type: "ResumeStream" });
    await lookAgain();
    expect([remote.askedAbout.length, lastGates.askedAbout.length]).toEqual([1, 1]);

    taken.resolve();
    await remote.untilAsked(2);
    await lastGates.untilAsked(2);
    remote.answer(2);
    lastGates.answer(2);
    await working;
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("start no unheld gate again before the one that was told to stop has ended, while the forge is asked", async () => {
    const { app, remote, lastGates, lookAgain, working } = await workUntilRemoteIsAsked();
    const left = Promise.withResolvers<void>();
    const { processesEndedAfterWork } = app.world;
    app.world.processesEndedAfterWork = async (work) => {
      await left.promise;
      return processesEndedAfterWork(work);
    };
    await tell(app, stream, { type: "CancelStream" });
    remote.answer(1, REMOTE_REFUSES);
    await lookAgain();
    await tell(app, stream, { type: "ResumeStream" });
    await lookAgain();
    expect([remote.askedAbout.length, lastGates.askedAbout.length]).toEqual([2, 1]);

    left.resolve();
    await lastGates.untilAsked(2);
    remote.answer(2);
    lastGates.answer(2);
    await working;
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("the round of unheld gates beside the checks at the remote", () => {
  const holdForDisk = {
    policy: WITH_FLOOR,
    whenBothAreNext: ({ disk }: BothRoundsBench) => {
      disk.free = 0;
    },
  };

  it("does not start on a commit that is no longer on top of the trunk", async () => {
    const bench = await workUntilRemoteIsAsked(holdForDisk);
    const { app, disk, remote, lastGates, lookAgain, working } = bench;
    const left = lastGates.askedAbout.length;
    app.world.memory.repository.land("more-notes.txt", "from elsewhere\n");
    disk.free = ROOMY_BYTES;
    const rounds = app.world.rounds.length;
    await lookAgain();
    expect([left, lastGates.askedAbout.length]).toEqual([0, 0]);
    expect(app.world.rounds.slice(rounds).map(namesOfGatesIn)).toEqual([["install", "tests"]]);
    expect((await kindsInLogOf(app, stream)).filter((kind) => kind === "StreamRebased")).toHaveLength(2);

    await remote.untilAsked(2);
    remote.answer(1, REMOTE_REFUSES);
    remote.answer(2);
    disk.free = ROOMY_BYTES;
    await lookAgain();
    lastGates.answer(1);
    await working;
    expect(app.world.trunk).toBe(lastGates.askedAbout[0]);
  });

  it("does not start on a commit that boros did not seal", async () => {
    const bench = await workUntilRemoteIsAsked(holdForDisk);
    const { app, disk, remote, lastGates, lookAgain, working } = bench;
    const planted = commitBesideBoros(app);
    disk.free = ROOMY_BYTES;
    await lookAgain();
    remote.answer(1);
    await working;
    expect(lastGates.askedAbout).toEqual([]);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "effect_failed",
      detail: `The branch of the stream stream-1 is at the commit ${planted}. boros did not seal it as the change that enters the trunk, so no unheld gate was started.`,
    });
  });
});
