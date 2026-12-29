import { MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Run } from "../check-runs.ts";
import {
  type AwaitedRun,
  findAwaitedCheck,
  findChecksPastTheirTime,
  isPastTimeToListChecks,
  isTimeOver,
  type MomentsOfJudgement,
  noteMomentFirstFound,
} from "../check-times.ts";

const NOON_MS = Date.parse("2026-12-27T12:00:00Z");
const TIMES = { timeoutMinutes: 60, startTimeoutMinutes: 240 };

const minutesAfterNoon = (minutes: number) => NOON_MS + minutes * MS_PER_MINUTE;

const runIn = (status: string, id = 7, started_at?: string | null): Run => ({
  id,
  name: "verify",
  status,
  conclusion: status === "completed" ? "cancelled" : null,
  started_at,
});

function sortOneCheck(runs: readonly AwaitedRun[], nowMs: number) {
  const answering = runIn("queued", 99);
  const { endless, neverStarted } = findChecksPastTheirTime([{ answering, runs }], TIMES, nowMs);
  return { endless: endless.includes(answering), neverStarted: neverStarted.includes(answering) };
}

const IN_TIME = { endless: false, neverStarted: false };
const ENDLESS = { endless: true, neverStarted: false };
const NEVER_STARTED = { endless: false, neverStarted: true };

describe("the time that a check has to end", () => {
  it.each([
    { minutes: 59, found: IN_TIME },
    { minutes: 60, found: ENDLESS },
    { minutes: 61, found: ENDLESS },
  ])(
    "is counted from the start that GitHub says, whenever the check was first found: $minutes minutes after it",
    ({ minutes, found }) => {
      const run = runIn("in_progress", 7, "2026-12-27T12:00:00Z");
      const nowMs = minutesAfterNoon(minutes);
      expect(sortOneCheck([{ run, firstFoundMs: nowMs }], nowMs)).toEqual(found);
      expect(sortOneCheck([{ run, firstFoundMs: minutesAfterNoon(-300) }], nowMs)).toEqual(found);
    },
  );

  it.each([undefined, null])(
    "is counted from the look that first found it in progress, when GitHub says %s of its start",
    (started_at) => {
      const awaited = { run: runIn("in_progress", 7, started_at), firstFoundMs: NOON_MS };
      expect(sortOneCheck([awaited], minutesAfterNoon(59))).toEqual(IN_TIME);
      expect(sortOneCheck([awaited], minutesAfterNoon(60))).toEqual(ENDLESS);
    },
  );
});

describe("the time that a check has to be started", () => {
  it.each(["queued", "waiting", "pending", "requested"])(
    "is counted from the look that first found it %s, whatever start GitHub says of it",
    (status) => {
      const awaited = { run: runIn(status, 7, "2026-12-26T12:00:00Z"), firstFoundMs: NOON_MS };
      expect(sortOneCheck([awaited], minutesAfterNoon(239))).toEqual(IN_TIME);
      expect(sortOneCheck([awaited], minutesAfterNoon(240))).toEqual(NEVER_STARTED);
      expect(sortOneCheck([awaited], minutesAfterNoon(241))).toEqual(NEVER_STARTED);
    },
  );
});

describe("a check with more than one run that has not ended", () => {
  const queued = { run: runIn("queued", 8), firstFoundMs: NOON_MS };
  const startedAfter = (minutes: number) => ({
    run: runIn("in_progress", 7, new Date(minutesAfterNoon(minutes)).toISOString()),
    firstFoundMs: NOON_MS,
  });

  it("is past its time to end as soon as one run is, though another is in time or not started", () => {
    const nowMs = minutesAfterNoon(60);
    expect(sortOneCheck([startedAfter(0), startedAfter(30)], nowMs)).toEqual(ENDLESS);
    expect(sortOneCheck([queued, startedAfter(0)], nowMs)).toEqual(ENDLESS);
  });

  it("was started when one run of it was, however long another waits for its start", () => {
    expect(sortOneCheck([queued, startedAfter(239)], minutesAfterNoon(240))).toEqual(IN_TIME);
  });

  it("was never started as soon as the time of one run is over, when none was started", () => {
    const later = { run: runIn("queued", 9), firstFoundMs: minutesAfterNoon(30) };
    expect(sortOneCheck([later, queued], minutesAfterNoon(240))).toEqual(NEVER_STARTED);
  });
});

describe("the checks that are past their time", () => {
  it("are told apart, each by the run that answers for it, in the order they were given", () => {
    const named = (name: string, status: string, firstFoundMs: number) => {
      const answering = { ...runIn(status), name };
      return { answering, runs: [{ run: answering, firstFoundMs }] };
    };
    const slow = [named("audit", "in_progress", NOON_MS), named("zip", "in_progress", NOON_MS)] as const;
    const queued = [named("build", "queued", NOON_MS), named("lint", "queued", NOON_MS)] as const;
    const nowMs = minutesAfterNoon(240);
    const inTime = [named("mutation", "in_progress", nowMs), named("verify", "queued", nowMs)] as const;

    expect(
      findChecksPastTheirTime([slow[0], queued[0], inTime[0], queued[1], inTime[1], slow[1]], TIMES, nowMs),
    ).toEqual({
      endless: [slow[0].answering, slow[1].answering],
      neverStarted: [queued[0].answering, queued[1].answering],
    });
  });
});

function judgementAt(minutes: number, earlier?: MomentsOfJudgement): MomentsOfJudgement {
  const kept = earlier ?? {
    firstInProgressMs: new Map(),
    firstNotStartedMs: new Map(),
    rerunAskedMs: new Map(),
  };
  return { ...kept, nowMs: minutesAfterNoon(minutes) };
}

describe("the runs of a check that is waited for", () => {
  it("are the ones of its name that have not ended, and no run of another check", () => {
    const queued = runIn("queued", 7);
    const going = runIn("in_progress", 8);
    const every = [runIn("completed", 3), queued, going, { ...runIn("queued", 9), name: "lint" }];
    const { answering, runs } = findAwaitedCheck(judgementAt(0), every, going);
    expect(answering).toBe(going);
    expect(runs.map(({ run }) => run)).toEqual([queued, going]);
  });

  it("are counted from the first look that found them as they are, and anew once they are started", () => {
    const queued = runIn("queued");
    const going = runIn("in_progress");
    const first = judgementAt(0);
    findAwaitedCheck(first, [queued], queued);
    const again = findAwaitedCheck(judgementAt(5, first), [queued], queued);
    expect(again.runs).toEqual([{ run: queued, firstFoundMs: NOON_MS }]);
    findAwaitedCheck(judgementAt(9, first), [going], going);
    const started = findAwaitedCheck(judgementAt(12, first), [going], going);
    expect(started.runs).toEqual([{ run: going, firstFoundMs: minutesAfterNoon(9) }]);
  });

  it("are counted each by itself", () => {
    const first = judgementAt(0);
    findAwaitedCheck(first, [runIn("queued", 7)], runIn("queued", 7));
    const newer = runIn("queued", 8);
    expect(findAwaitedCheck(judgementAt(5, first), [newer], newer).runs).toEqual([
      { run: newer, firstFoundMs: minutesAfterNoon(5) },
    ]);
  });

  it("are the one that ended, from the moment a new run was asked for, until that run is listed", () => {
    const dropped = runIn("completed", 7);
    const moments = judgementAt(5);
    moments.rerunAskedMs.set(7, NOON_MS);
    expect(findAwaitedCheck(moments, [runIn("completed", 3), dropped], dropped).runs).toEqual([
      { run: dropped, firstFoundMs: NOON_MS },
    ]);
  });
});

describe("the moment that a judgement first found something", () => {
  it("is the look that found it, and stays so at every later look", () => {
    const firstFoundMs = new Map<number, number>();
    expect(noteMomentFirstFound(firstFoundMs, 3, NOON_MS)).toBe(NOON_MS);
    expect(noteMomentFirstFound(firstFoundMs, 3, minutesAfterNoon(1))).toBe(NOON_MS);
    expect(noteMomentFirstFound(firstFoundMs, 4, minutesAfterNoon(1))).toBe(minutesAfterNoon(1));
  });
});

describe("a time in minutes", () => {
  it("is over at its last minute, and not before", () => {
    expect(isTimeOver(NOON_MS, 5, minutesAfterNoon(5) - 1)).toBe(false);
    expect(isTimeOver(NOON_MS, 5, minutesAfterNoon(5))).toBe(true);
  });
});

describe("the time in which GitHub lists the first check of a commit", () => {
  it.each([
    { timeoutMinutes: 60, minutes: 3 },
    { timeoutMinutes: 3, minutes: 3 },
    { timeoutMinutes: 1, minutes: 1 },
  ])(
    "is over after $minutes minutes when a check has $timeoutMinutes to end",
    ({ timeoutMinutes, minutes }) => {
      const times = { ...TIMES, timeoutMinutes };
      expect(isPastTimeToListChecks(minutes * MS_PER_MINUTE - 1, times)).toBe(false);
      expect(isPastTimeToListChecks(minutes * MS_PER_MINUTE, times)).toBe(true);
    },
  );
});
