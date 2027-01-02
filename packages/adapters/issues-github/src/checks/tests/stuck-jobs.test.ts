import { ForgeGaveNoAnswer, WaitGivenUp } from "@boros/application";
import { afterEach, describe, expect, it } from "vitest";
import { logAt, minutesWaited, rerunOf, run, startedAfter } from "../../testing/judging.ts";
import {
  callEveryWaitingJobStuck,
  callStuck,
  cancelled,
  going,
  judgeCalling,
  NOT_JUDGED,
  passed,
  queued,
  STUCK,
  waitsAlone,
} from "../../testing/judging-stuck.ts";
import { removePlayedStages } from "../../testing/played-stage.ts";
import { REPOSITORY } from "../../testing/shop.ts";

afterEach(removePlayedStages);

const SEEN = (id: number) => `https://github.com/${REPOSITORY}/runs/${id}`;
const POLL_MS = 15_000;

describe("whoever asks GitHub for a judgement, and can tell a stuck job", () => {
  it("hears at each reading what the jobs of the commit do, before any check is listed and after the last ended", async () => {
    const { judging, told } = judgeCalling(
      () => [],
      [[], [queued("verify", 7), going("lint", 2)], [going("verify", 7)], [passed("verify", 7)]],
    );
    expect(await judging).toEqual({ kind: "passed" });
    expect(told).toEqual([
      { kind: "not_listed" },
      waitsAlone("verify", 7, 1),
      { kind: "no_job_waits", running: 1 },
      { kind: "no_job_waits", running: 0 },
    ]);
  });

  it("has nothing run again while it calls no job stuck, however long one waits", async () => {
    const { judging, waits, changed } = judgeCalling(() => [], [[queued("verify", 7)]]);
    await expect(judging).rejects.toThrow(
      new Error(`${NOT_JUDGED} the check verify was not started in 5 minutes. ${SEEN(7)}`),
    );
    expect(minutesWaited(waits)).toBe(5);
    expect(changed()).toEqual([]);
  });

  it("has nothing run again by naming a job that runs or that is not of the commit", async () => {
    const { judging, changed } = judgeCalling(callStuck(2, 99), [
      [queued("verify", 7), going("lint", 2)],
      [passed("verify", 7), passed("lint", 2)],
    ]);
    expect(await judging).toEqual({ kind: "passed" });
    expect(changed()).toEqual([]);
  });

  it("has nothing run again by naming no job that waits once a check is past its time", async () => {
    const { judging, changed } = judgeCalling(callEveryWaitingJobStuck, [
      [startedAfter(-60, going("lint", 2)), queued("verify", 7)],
    ]);
    expect(await judging).toMatchObject({ kind: "failed", gate: "lint" });
    expect(changed()).toEqual([]);
  });

  it("ends the wait with what it throws, as it is", async () => {
    const givenUp = new WaitGivenUp();
    const throwGivenUp = () => {
      throw givenUp;
    };
    const { judging, changed } = judgeCalling(throwGivenUp, [[queued("verify", 7)]]);
    await expect(judging).rejects.toBe(givenUp);
    expect(changed()).toEqual([]);
  });
});

describe("a job that is called stuck", () => {
  it("is run again once, and the checks pass when its new run ends well, though the replaced run is still queued", async () => {
    const first = queued("verify", 7);
    const { judging, told, changed, waits } = judgeCalling(callEveryWaitingJobStuck, [[first]], {
      again: { 7: [[first], [first], [first, going("verify", 8)], [first, passed("verify", 8)]] },
    });
    expect(await judging).toEqual({ kind: "passed" });
    expect(changed()).toEqual([`POST ${rerunOf(7)}`]);
    expect(waits).toEqual([POLL_MS, POLL_MS, POLL_MS, POLL_MS]);
    expect(told.slice(-2)).toEqual([
      { kind: "no_job_waits", running: 1 },
      { kind: "no_job_waits", running: 0 },
    ]);
  });

  it("is waited for by its new run alone, which is refused as any other", async () => {
    const first = queued("verify", 7);
    const { judging } = judgeCalling(
      callStuck(7),
      [[first]],
      { again: { 7: [[run("verify", "completed", "failure", 8), first]] } },
      logAt(8, "3 tests failed\n"),
    );
    expect(await judging).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as failure. ${SEEN(8)}\nThe end of what it printed:\n3 tests failed\n`,
    });
  });

  it("is run again no more than the project says, counted from what GitHub lists, and then the question fails by its name", async () => {
    const runs = [queued("verify", 9), queued("verify", 8), queued("verify", 7)];
    const { judging, changed } = judgeCalling(callEveryWaitingJobStuck, [runs.slice(2)], {
      again: { 7: [runs.slice(1)], 8: [runs] },
    });
    await expect(judging).rejects.toThrow(
      new Error(`${NOT_JUDGED} the check verify ${STUCK} Times it was asked to run: 3. ${SEEN(9)}`),
    );
    expect(changed()).toEqual([`POST ${rerunOf(7)}`, `POST ${rerunOf(8)}`]);
  });

  it("is not charged a run that GitHub skipped", async () => {
    const before = [run("verify", "completed", "skipped", 6), queued("verify", 7)];
    const { judging, changed } = judgeCalling(callStuck(7), [before], {
      reruns: 1,
      again: { 7: [[...before, passed("verify", 8)]] },
    });
    expect(await judging).toEqual({ kind: "passed" });
    expect(changed()).toEqual([`POST ${rerunOf(7)}`]);
  });

  it("is not run again when the project asks for no new run", async () => {
    const { judging, changed } = judgeCalling(callStuck(7), [[queued("verify", 7)]], { reruns: 0 });
    await expect(judging).rejects.toThrow(
      new Error(`${NOT_JUDGED} the check verify ${STUCK} Times it was asked to run: 1. ${SEEN(7)}`),
    );
    expect(changed()).toEqual([]);
  });

  it("is waited for by the new run that a boros before this one asked for, and counted with it", async () => {
    const listed = [queued("verify", 7), queued("verify", 8)];
    const waiting = judgeCalling(() => [], [listed, [queued("verify", 7), passed("verify", 8)]], {
      reruns: 1,
    });
    expect(await waiting.judging).toEqual({ kind: "passed" });
    expect(waiting.told[0]).toEqual(waitsAlone("verify", 8));
    expect(waiting.changed()).toEqual([]);

    const stuck = judgeCalling(callEveryWaitingJobStuck, [listed], { reruns: 1 });
    await expect(stuck.judging).rejects.toThrow("Times it was asked to run: 2.");
    expect(stuck.changed()).toEqual([]);
  });

  it("fails the question with what GitHub said when it will not run it again", async () => {
    const refusal = { status: 403, body: { message: "This workflow run is already running" } };
    const { judging } = judgeCalling(
      callStuck(7),
      [[passed("lint", 2), queued("verify", 7)]],
      {},
      {
        [rerunOf(7)]: refusal,
      },
    );
    await expect(judging).rejects.toThrow(
      new Error(
        `${NOT_JUDGED} the check verify ${STUCK} Times it was asked to run: 1. ${SEEN(7)} It was not run again: GitHub answered 403 to POST ${rerunOf(7)}: This workflow run is already running`,
      ),
    );
  });

  it("ends the question as a silence when GitHub gives no answer to the call for its new run", async () => {
    const { judging } = judgeCalling(callStuck(7), [[queued("verify", 7)]], {}, { [rerunOf(7)]: "silence" });
    await expect(judging).rejects.toBeInstanceOf(ForgeGaveNoAnswer);
  });

  it("is not run again once the wait was given up", async () => {
    let isGivenUp = false;
    const giveUpAndCallStuck = () => {
      isGivenUp = true;
      return ["7"];
    };
    const { judging, changed } = judgeCalling(
      giveUpAndCallStuck,
      [[queued("verify", 7)]],
      {},
      {},
      () => isGivenUp,
    );
    await expect(judging).rejects.toThrow("It was not run again: nobody waits for it any more.");
    expect(changed()).toEqual([]);
  });
});

describe("a stuck job with no run left, beside another check", () => {
  const stuck = queued("audit", 3);
  const none = { reruns: 0 };

  it("is named last when the other refused the work, which is answered first", async () => {
    const refused = run("verify", "completed", "failure", 7);
    const logs = logAt(7, "3 tests failed\n");
    const { judging } = judgeCalling(callStuck(3), [[stuck, refused]], none, logs);
    expect(await judging).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as failure. ${SEEN(7)}\nThe end of what it printed:\n3 tests failed\n\nThese checks had not ended: audit.`,
    });
  });

  it("is named, and not one that GitHub ended before it judged the work", async () => {
    const { judging, changed } = judgeCalling(callStuck(3), [[stuck, cancelled("verify", 7)]], none);
    await expect(judging).rejects.toThrow(`${NOT_JUDGED} the check audit ${STUCK}`);
    expect(changed()).toEqual([]);
  });
});
