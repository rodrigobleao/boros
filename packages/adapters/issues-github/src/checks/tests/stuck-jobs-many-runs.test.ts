import { afterEach, describe, expect, it } from "vitest";
import { COMMIT, listedForMinutes, minutesWaited, rerunOf, startedAfter } from "../../testing/judging.ts";
import {
  callEveryWaitingJobStuck,
  callStuck,
  cancelled,
  going,
  inSuite,
  judgeCalling,
  NOT_JUDGED,
  passed,
  queued,
  waitsAlone,
} from "../../testing/judging-stuck.ts";
import { checkIn, TRUNK_SUITE, trunkChecksOf, trunkRun } from "../../testing/judging-trunk.ts";
import { playStageOfChecks, removePlayedStages } from "../../testing/played-stage.ts";
import { REPOSITORY } from "../../testing/shop.ts";

afterEach(removePlayedStages);

const SEEN = (id: number) => `https://github.com/${REPOSITORY}/runs/${id}`;

describe("two stuck jobs", () => {
  it("are run again one at a time, the first by name first, and the second only once the new run of the first ended", async () => {
    const both = [queued("verify", 7), queued("audit", 3)];
    const { judging, changed, waits } = judgeCalling(callStuck(3, 7), [both], {
      again: {
        3: [both, [...both, queued("audit", 8)], [...both, going("audit", 8)], [...both, passed("audit", 8)]],
        7: [[...both, passed("audit", 8), passed("verify", 9)]],
      },
    });
    expect(await judging).toEqual({ kind: "passed" });
    expect(changed()).toEqual([`POST ${rerunOf(3)}`, `POST ${rerunOf(7)}`]);
    expect(waits).toHaveLength(5);
  });

  it("are run again beginning with the new run that is stuck too, since the other waits for it", async () => {
    const listed = [queued("audit", 3), queued("verify", 7), queued("verify", 8)];
    const { judging, changed } = judgeCalling(callEveryWaitingJobStuck, [listed], {
      again: {
        8: [[...listed, passed("verify", 9)]],
        3: [[...listed, passed("verify", 9), passed("audit", 10)]],
      },
    });
    expect(await judging).toEqual({ kind: "passed" });
    expect(changed()).toEqual([`POST ${rerunOf(8)}`, `POST ${rerunOf(3)}`]);
  });

  it("are two checks when they have one name in two workflows: each has its own runs, and both are waited for", async () => {
    const one = inSuite(1, queued("verify", 3));
    const other = inSuite(2, queued("verify", 7));
    const afterFirst = [one, other, inSuite(1, passed("verify", 8))];
    const { judging, told, changed } = judgeCalling(callEveryWaitingJobStuck, [[one, other]], {
      reruns: 1,
      again: { 3: [afterFirst], 7: [[...afterFirst, inSuite(2, passed("verify", 9))]] },
    });
    expect(await judging).toEqual({ kind: "passed" });
    expect(told[0]).toMatchObject({ waiting: [{ id: "3" }, { id: "7" }] });
    expect(told[1]).toEqual(waitsAlone("verify", 7));
    expect(changed()).toEqual([`POST ${rerunOf(3)}`, `POST ${rerunOf(7)}`]);
  });
});

describe("a stuck job of one name with a check that ended well in another workflow", () => {
  it("is waited for until its new run is listed, though GitHub ended the run that it replaces", async () => {
    const other = inSuite(2, passed("verify", 7));
    const ended = inSuite(1, cancelled("verify", 3));
    const { judging, changed, waits } = judgeCalling(
      callStuck(3),
      [[inSuite(1, queued("verify", 3)), other]],
      {
        again: {
          3: [
            [ended, other],
            [ended, other, inSuite(1, passed("verify", 8))],
          ],
        },
      },
    );
    expect(await judging).toEqual({ kind: "passed" });
    expect(changed()).toEqual([`POST ${rerunOf(3)}`]);
    expect(waits).toHaveLength(2);
  });

  it("was not started, by its name and its address, when GitHub ended the run that it replaces and never lists the new one", async () => {
    const other = inSuite(2, passed("verify", 7));
    const ended = inSuite(1, cancelled("verify", 3));
    const { judging, changed, waits } = judgeCalling(
      callStuck(3),
      [[inSuite(1, queued("verify", 3)), other]],
      { again: { 3: [[ended, other]] } },
    );
    await expect(judging).rejects.toThrow(
      new Error(`${NOT_JUDGED} the check verify was not started in 5 minutes. ${SEEN(3)}`),
    );
    expect(changed()).toEqual([`POST ${rerunOf(3)}`]);
    expect(minutesWaited(waits)).toBe(5);
  });
});

describe("the times of a job that was called stuck", () => {
  const first = queued("verify", 7);

  it("give its new run the time to start from when it was asked for, also once GitHub lists it", async () => {
    const judged = judgeCalling(
      (): readonly string[] => (minutesWaited(judged.waits) === 2 ? ["7"] : []),
      [[first]],
      { again: { 7: [...listedForMinutes(3, [first]), [first, queued("verify", 8)]] } },
    );
    await expect(judged.judging).rejects.toThrow(
      new Error(`${NOT_JUDGED} the check verify was not started in 5 minutes. ${SEEN(8)}`),
    );
    expect(minutesWaited(judged.waits)).toBe(7);
  });

  it("count the newest of two new runs from when that one was asked for, in whatever order GitHub lists them", async () => {
    const second = queued("verify", 8);
    const judged = judgeCalling(
      (): readonly string[] => {
        const minutes = minutesWaited(judged.waits);
        if (minutes === 0) return ["7"];
        return minutes === 3 ? ["8"] : [];
      },
      [[first]],
      { again: { 7: [[second, first]], 8: [[queued("verify", 9), second, first]] } },
    );
    await expect(judged.judging).rejects.toThrow(`was not started in 5 minutes. ${SEEN(9)}`);
    expect(minutesWaited(judged.waits)).toBe(8);
  });

  it("are not begun again when it is called stuck only once its time to be started is over", async () => {
    const judged = judgeCalling(
      (): readonly string[] => (minutesWaited(judged.waits) === 5 ? ["7"] : []),
      [[first]],
    );
    await expect(judged.judging).rejects.toThrow("the check verify was not started in 5 minutes.");
    expect(judged.changed()).toEqual([]);
  });

  it("give its new run the time to end from its own start", async () => {
    const begun = [first, startedAfter(4, going("verify", 8))];
    const { judging, waits } = judgeCalling(callStuck(7), [[first]], {
      timeoutMinutes: 3,
      again: { 7: [...listedForMinutes(4, [first, queued("verify", 8)]), begun] },
    });
    expect(await judging).toMatchObject({ kind: "failed", gate: "verify" });
    expect(minutesWaited(waits)).toBe(7);
  });
});

describe("a judgement with no question of whoever asks", () => {
  const replacedAndPassed = [queued("verify", 7), passed("verify", 8)];

  it("waits for every run that is queued, and has none run again", async () => {
    const { judging, changed } = judgeCalling(undefined, [replacedAndPassed]);
    await expect(judging).rejects.toThrow("the check verify was not started in 5 minutes.");
    expect(changed()).toEqual([]);
  });

  it("does the same for a trunk", async () => {
    const waiting = { ...checkIn(TRUNK_SUITE, "verify", null, 7), status: "queued" };
    const runs = [waiting, checkIn(TRUNK_SUITE, "verify", "success", 8)];
    const moments = [{ suites: [trunkRun()], runs }];
    const { checks, project, changed } = trunkChecksOf(playStageOfChecks(), moments);
    await expect(checks.judgeTrunk(project, COMMIT)).rejects.toThrow(
      "the check verify was not started in 5 minutes.",
    );
    expect(changed()).toEqual([]);
  });
});
