import { describe, expect, it } from "vitest";
import type { FileNews } from "../file-news.ts";
import { type Look, lookForOvertime, type TimeLimits } from "../overtime.ts";

const STARTED_AT = 1_000;

const LIMITS: TimeLimits = {
  kind: "each file",
  timeoutMsOfFile: new Map([
    ["short.test.ts", 100],
    ["long.test.ts", 250],
  ]),
  quietMs: 400,
};

const RUN_OVER: Look = { kind: "run over its limit" };

function started(file: string, atMs: number): FileNews {
  return { event: "started", file, atMs };
}

function ended(file: string, atMs: number): FileNews {
  return { event: "ended", file, atMs };
}

function fileOver(file: string): Look {
  return { kind: "file over its limit", file };
}

function lookAgainIn(inMs: number): Look {
  return { kind: "look again", inMs };
}

function lookAt(nowMs: number, ...told: readonly FileNews[]): Look {
  return lookForOvertime(LIMITS, STARTED_AT, told, nowMs);
}

describe("a file that is going on", () => {
  it.each([
    ["just below its limit is let go on", 2_099, lookAgainIn(1)],
    ["on its limit is let go on", 2_100, lookAgainIn(0)],
    ["just above its limit is over it", 2_101, fileOver("short.test.ts")],
  ])("%s", (_when, nowMs, look) => {
    expect(lookAt(nowMs, started("short.test.ts", 2_000))).toEqual(look);
  });

  it("is over its own limit whichever other files wait, ended or go on under theirs", () => {
    const told = [
      started("short.test.ts", 2_000),
      ended("short.test.ts", 2_050),
      started("long.test.ts", 2_060),
      started("short.test.ts", 2_300),
    ];
    expect(lookAt(2_311, ...told)).toEqual(fileOver("long.test.ts"));
  });

  it("has no time running while it waits for its turn, however long another goes on", () => {
    expect(lookAt(2_240, started("long.test.ts", 2_000))).toEqual(lookAgainIn(10));
  });

  it("is not over the limit of another that goes on at the same time, and the nearest limit is waited for", () => {
    const told = [started("long.test.ts", 2_000), started("short.test.ts", 2_130)];
    expect(lookAt(2_200, ...told)).toEqual(lookAgainIn(30));
    expect(lookAt(2_231, ...told)).toEqual(fileOver("short.test.ts"));
    expect(lookAt(2_231, ...told, ended("short.test.ts", 2_229))).toEqual(lookAgainIn(19));
  });

  it("keeps the run from being over its quiet time", () => {
    const limits: TimeLimits = { ...LIMITS, quietMs: 50 };
    expect(lookForOvertime(limits, STARTED_AT, [started("long.test.ts", 2_000)], 2_249)).toEqual(
      lookAgainIn(1),
    );
  });
});

describe("a file that ended", () => {
  it("has no time running, also when an end told in time is read after its limit was over", () => {
    const told = [started("short.test.ts", 2_000), ended("short.test.ts", 2_099)];
    expect(lookAt(2_300, ...told)).toEqual(lookAgainIn(100));
  });
});

describe("the wait before the next look", () => {
  it("is never longer than the shortest limit, which a file not told yet could be over by then", () => {
    expect(lookAt(1_000)).toEqual(lookAgainIn(100));
    expect(lookAt(2_010, started("long.test.ts", 2_000))).toEqual(lookAgainIn(100));
  });
});

describe("the quiet time of a run", () => {
  it.each([
    ["just below its end", 1_399, lookAgainIn(1)],
    ["on its end", 1_400, lookAgainIn(0)],
    ["just above its end", 1_401, RUN_OVER],
  ])("counts from the start of the run while no file is told, %s", (_when, nowMs, look) => {
    expect(lookAt(nowMs)).toEqual(look);
  });

  it("starts again when a file ends", () => {
    const told = [started("short.test.ts", 1_300), ended("short.test.ts", 1_350)];
    expect(lookAt(1_750, ...told)).toEqual(lookAgainIn(0));
    expect(lookAt(1_751, ...told)).toEqual(RUN_OVER);
  });

  it("starts again when a file starts, also one that nobody gave, which has no limit of its own", () => {
    const told = [
      started("short.test.ts", 1_300),
      ended("short.test.ts", 1_350),
      started("stranger.test.ts", 1_390),
    ];
    expect(lookAt(1_790, ...told)).toEqual(lookAgainIn(0));
    expect(lookAt(1_791, ...told)).toEqual(RUN_OVER);
  });

  it("does not run while a file that was given goes on beside one that nobody gave", () => {
    const told = [started("long.test.ts", 2_000), started("stranger.test.ts", 2_001)];
    expect(lookAt(2_250, ...told)).toEqual(lookAgainIn(0));
    expect(lookAt(2_251, ...told)).toEqual(fileOver("long.test.ts"));
  });
});

describe("a run with one limit for the whole of it", () => {
  const limits: TimeLimits = { kind: "whole run", timeoutMs: 500 };
  const told = [started("short.test.ts", 1_010), ended("short.test.ts", 1_020)];

  it("goes on until that limit is over, whatever its files are told to do", () => {
    expect(lookForOvertime(limits, STARTED_AT, told, 1_100)).toEqual(lookAgainIn(400));
    expect(lookForOvertime(limits, STARTED_AT, told, 1_500)).toEqual(lookAgainIn(0));
    expect(lookForOvertime(limits, STARTED_AT, told, 1_501)).toEqual(RUN_OVER);
  });
});
