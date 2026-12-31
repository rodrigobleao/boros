import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { type JudgeBench, prepareJudgeOf } from "../../testing/judge-bench.ts";
import { openTrialBench, type TrialBench } from "../../testing/trial-bench.ts";
import type { LookAtVersion } from "../looks-at-version.ts";

const EVERY_MS = 10_000;
const LIMIT_MS = 7 * 60_000;
const LOOKS_BEFORE_THE_LAST = LIMIT_MS / EVERY_MS;
const AN_HOUR_MS = 60 * 60_000;

let bench: TrialBench;
let judging: JudgeBench;
beforeEach(async () => {
  bench = await openTrialBench();
  judging = prepareJudgeOf(bench);
});
afterEach(() => bench.remove());

function shortOf(commit: string): string {
  return commit.slice(0, 10);
}

function endAtWait(nth: number, exitCode: number): void {
  judging.onWait = () => {
    if (judging.waits.length === nth) judging.end({ exitCode, how: "it ended", lastPrinted: "" });
  };
}

function toldOfGoingBack(...wrong: string[]): string {
  const { left, taken } = bench;
  const refused = `commit ${shortOf(taken)} was taken and did not prove itself, and ${shortOf(left)} runs again`;
  return [`boros: ${refused}`, "What was wrong with it:", ...wrong.map((line) => `  ${line}`)].join("\n");
}

describe("a version on trial that works", () => {
  it("is counted as started before it starts, and proves itself when all three things hold", async () => {
    const running = judging.judge();
    await waitOnTheClockUntil(() => bench.trial() === undefined);
    judging.end({ exitCode: 3, how: "it ended with exit code 3", lastPrinted: "" });

    expect(await running).toBe(3);
    expect(judging.startsCounted).toEqual([1]);
    expect(judging.looked).toEqual(["pass", "api", "doctor"]);
    expect(judging.calls).toEqual(["started"]);
    expect(judging.told).toEqual([]);
    expect(bench.commits()).toEqual({ runtime: bench.taken, previous: bench.left, discarded: undefined });
  });

  it("is looked at again every ten seconds, and its doctor only once a pass ended and the API answers", async () => {
    judging.wrong.pass = "No pass.";
    judging.wrong.api = "No answer.";
    judging.onWait = () => {
      if (judging.waits.length === 1) judging.wrong.pass = undefined;
      if (judging.waits.length === 2) judging.wrong.api = undefined;
    };
    const running = judging.judge();
    await waitOnTheClockUntil(() => bench.trial() === undefined);
    judging.end({ exitCode: 0, how: "it ended with exit code 0", lastPrinted: "" });

    await running;
    expect(judging.waits).toEqual([EVERY_MS, EVERY_MS]);
    expect(judging.looked).toEqual(["pass", "pass", "api", "pass", "api", "doctor"]);
  });

  it("starts again and is not given up when it ends an hour after it proved itself", async () => {
    const proving = judging.judge();
    await waitOnTheClockUntil(() => bench.trial() === undefined);
    judging.clock.advance(AN_HOUR_MS);
    judging.end({ exitCode: 1, how: "it ended with exit code 1", lastPrinted: "" });
    expect(await proving).toBe(1);

    judging.wrong.api = "No answer.";
    for (const [exitCode, starts] of [
      [1, 2],
      [7, 3],
    ] as const) {
      const again = judging.judge();
      await waitOnTheClockUntil(() => judging.startsCounted.length === starts);
      judging.end({ exitCode, how: `it ended with exit code ${exitCode}`, lastPrinted: "" });
      expect(await again).toBe(exitCode);
    }

    expect(judging.calls).toEqual(["started", "started", "started"]);
    expect(judging.looked).toEqual(["pass", "api", "doctor"]);
    expect(judging.told).toEqual([]);
    expect(bench.commits()).toMatchObject({ runtime: bench.taken });
  });
});

describe("a version on trial when its time has passed", () => {
  it.each([
    ["serves and never answers", { api: "Its API did not answer." }],
    ["answers and whose pass never ends", { pass: "No pass of its work ended well." }],
    ["has a doctor that finds a fault", { doctor: "Its doctor found:\n  database: It is gone." }],
  ])("is given up when it %s, and the previous one is put back", async (_what, wrong) => {
    Object.assign(judging.wrong, wrong);

    expect(await judging.judge()).toBe(0);

    const lines = Object.values(wrong).flatMap((said) => said.split("\n").map((line) => line.trim()));
    expect(judging.told).toEqual([toldOfGoingBack("It did not prove itself in 7 minutes.", ...lines)]);
    expect(judging.calls).toEqual(["started", "went back", "ended in time"]);
    expect(bench.commits()).toEqual({ runtime: bench.left, previous: undefined, discarded: bench.taken });
    expect(bench.trial()).toBeUndefined();
    expect((await bench.records()).at(-1)).toMatchObject({
      kind: "updateRefused",
      stage: "trial",
      tried: bench.taken,
      running: bench.left,
      said: ["It did not prove itself in 7 minutes.", ...Object.values(wrong)].join("\n"),
    });
  });

  it("is looked at once more, at all three, and all that does not hold is told", async () => {
    Object.assign(judging.wrong, { pass: "No pass.", api: "No answer.", doctor: "A fault." });

    await judging.judge();

    expect(judging.waits).toHaveLength(LOOKS_BEFORE_THE_LAST);
    expect(judging.looked).toHaveLength(LOOKS_BEFORE_THE_LAST + 3);
    expect(judging.looked.slice(-4)).toEqual(["pass", "pass", "api", "doctor"]);
    expect(judging.told).toEqual([
      toldOfGoingBack("It did not prove itself in 7 minutes.", "No pass.", "No answer.", "A fault."),
    ]);
  });

  it("looks once more after a sleep past the limit, and finds that the version works", async () => {
    judging.wrong.pass = "No pass.";
    judging.onLook = () => {
      if (judging.looked.length === 1) judging.clock.advance(8 * AN_HOUR_MS);
    };
    judging.onWait = () => {
      judging.wrong.pass = undefined;
    };
    const running = judging.judge();
    await waitOnTheClockUntil(() => bench.trial() === undefined);
    judging.end({ exitCode: 0, how: "it ended with exit code 0", lastPrinted: "" });

    await running;
    expect(judging.told).toEqual([]);
    expect(judging.looked).toEqual(["pass", "pass", "api", "doctor"]);
    expect(bench.commits()).toMatchObject({ runtime: bench.taken });
  });

  it("has its time counted from this start, and not from the one before", async () => {
    judging.wrong.api = "No answer.";
    endAtWait(1, 1);
    await judging.judge();
    judging.clock.advance(AN_HOUR_MS);
    judging.waits.length = 0;
    endAtWait(LOOKS_BEFORE_THE_LAST - 1, 1);

    await judging.judge();

    expect(judging.waits.length).toBeGreaterThanOrEqual(LOOKS_BEFORE_THE_LAST - 1);
    expect(judging.told.join("")).toContain("It was started 2 times and did not prove itself");
  });

  it("writes the verdict with what was wrong before it goes back", async () => {
    judging.wrong.api = "No answer.";
    const seen: unknown[] = [];

    await judging.judge({
      goBack: async () => {
        seen.push(bench.trial()?.givenUp);
        return { kind: "wentBack" };
      },
    });

    expect(seen).toEqual([{ why: "It did not prove itself in 7 minutes.\nNo answer." }]);
  });

  it("is ended also when the boros at work was not seen to end, and that is told", async () => {
    judging.wrong.api = "No answer.";

    await judging.judge({
      goBack: async () => ({ kind: "wentBackWithBorosUnended", why: "process 7 was not seen to end" }),
    });

    const [first = "", ...others] = judging.told.join("").split("\n");
    expect(first).toBe(
      `boros: commit ${shortOf(bench.taken)} was taken and did not prove itself, and ${shortOf(bench.left)} runs again; process 7 was not seen to end`,
    );
    expect(others).toEqual([
      "What was wrong with it:",
      "  It did not prove itself in 7 minutes.",
      "  No answer.",
    ]);
    expect(judging.calls).toEqual(["started", "ended in time"]);
  });
});

describe("a look at a version on trial", () => {
  it("is given the version that serves, and is stopped once that version ended", async () => {
    const given: [number | undefined, AbortSignal][] = [];
    const lastingLook: LookAtVersion = ({ pid }, stop) => {
      given.push([pid, stop]);
      return new Promise(() => {});
    };

    const running = judging.judge({ looksFromCheapest: [lastingLook] });
    await waitOnTheClockUntil(() => given.length === 1);
    expect(given).toMatchObject([[4_000_001, { aborted: false }]]);
    judging.end({ exitCode: 1, how: "it ended with exit code 1", lastPrinted: "" });

    expect(await running).toBe(1);
    expect(given).toMatchObject([[4_000_001, { aborted: true }]]);
    expect(bench.trial()).toMatchObject({ timesStarted: 1 });
  });
});

describe("a signal to end", () => {
  it("in the first start leaves the mark that a judge began, which was there before the version", async () => {
    judging.wrong.api = "No answer.";
    judging.onLook = () => {
      expect(bench.trial()).toMatchObject({ judgeBegan: true, timesStarted: 1 });
      judging.tellToEnd();
    };

    expect(await judging.judge()).toBe(0);

    expect(judging.looked.length).toBeGreaterThan(0);
    expect(bench.trial()).toMatchObject({ judgeBegan: true, timesStarted: 0 });
  });

  it("is handed to the version, whose ending is kept and not counted, whatever the starts before", async () => {
    judging.wrong.api = "No answer.";
    endAtWait(1, 1);
    await judging.judge();
    judging.waits.length = 0;
    judging.onWait = () => {
      if (judging.waits.length === 1) judging.tellToEnd();
    };

    expect(await judging.judge()).toBe(0);

    expect(judging.startsCounted).toEqual([1, 2]);
    expect(judging.calls).toEqual(["started", "started", "told to end"]);
    expect(bench.trial()).toMatchObject({
      judgeBegan: true,
      timesStarted: 1,
      endOfLastStart: { how: "it ended with exit code 0", lastPrinted: "closed" },
    });
    expect(bench.trial()?.givenUp).toBeUndefined();
    expect(judging.told).toEqual([]);
  });

  it("is handed to a version that proved itself too", async () => {
    const running = judging.judge();
    await waitOnTheClockUntil(() => bench.trial() === undefined);
    judging.tellToEnd();

    expect(await running).toBe(0);
    expect(judging.calls).toEqual(["started", "told to end"]);
  });

  it("starts nothing and counts nothing when it comes before the start", async () => {
    judging.tellToEnd();

    expect(await judging.judge()).toBe(0);

    expect(judging.calls).toEqual([]);
    expect(bench.trial()).toMatchObject({ timesStarted: 0 });
    expect(bench.trial()?.judgeBegan).toBeUndefined();
  });
});
