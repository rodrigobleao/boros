import { reportOn, summaryOver, WorkSummarySchema } from "@boros/application";
import { finding } from "@boros/application/testing";
import { MAX_SUMMARY_CHARS, RuntimeNameSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { TroublesSaidOnce } from "../../shared/troubles.ts";
import { type Call, ENDED_WELL, SHOP, said, useCommandLineBench } from "../../testing/command-line-bench.ts";

const benchOfTest = useCommandLineBench();

const isLineOfOutput = ([part]: Call): boolean => part === "output";

describe("boros run", () => {
  it.each([
    ["works until nothing is left to do now", [], false],
    ["waits for a runtime that is out of quota with --wait", ["--wait"], true],
  ])("%s, and then says where each stream is", async (_what, more, wait) => {
    const bench = benchOfTest();
    const toldToStop = Promise.resolve();
    const done = await bench.carryOut(["run", ...more, ...bench.ofShop], {
      waitForSignalToStop: () => toldToStop,
      overview: async () => ["books  merged at 0123456789", "tea  planning"],
    });
    expect(done).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual(
      bench.callsAroundApplication(
        ["waitForSignalToStop"],
        ["workUntilToldToStop", bench.app, bench.dataDir, wait, toldToStop],
        ["overview", bench.app],
        ...said("books  merged at 0123456789", "tea  planning"),
      ),
    );
  });
});

describe("boros status", () => {
  it("says the lines of the status of the project", async () => {
    const bench = benchOfTest();
    const lines = ["1 under way, 0 merged in the last 24 hours", "books  planning"];
    expect(await bench.carryOut(["status", ...bench.ofShop], { status: async () => lines })).toEqual(
      ENDED_WELL,
    );
    expect(bench.calls).toStrictEqual(
      bench.callsAroundApplication(
        ["status", bench.app, SHOP],
        ...said("1 under way, 0 merged in the last 24 hours", "books  planning"),
      ),
    );
  });
});

describe("boros stop", () => {
  it.each([
    ["ended a boros that was working", true, "stopped 2 under way, and the boros that was working"],
    ["found no boros working", false, "stopped 2 under way"],
  ])("says that it %s, and opens no application", async (_what, worker, line) => {
    const bench = benchOfTest();
    const done = await bench.carryOut(["stop", ...bench.ofShop], {
      stopAll: async () => ({ worker, jobs: 2 }),
    });
    expect(done).toEqual(ENDED_WELL);
    const stopped = ["stopAll", bench.dataDir, expect.any(TroublesSaidOnce)];
    expect(bench.calls).toStrictEqual([stopped, ...said(line)]);
  });

  it("says on the error output what the stop tells as a trouble, and still ends well", async () => {
    const bench = benchOfTest();
    const done = await bench.carryOut(["stop", ...bench.ofShop], {
      stopAll: async (_dataDir, troubles) => {
        troubles?.tell({ kind: "ended", about: "a folder" }, ["A folder was not removed."]);
        return { worker: false, jobs: 1 };
      },
    });
    expect(done).toEqual({ ...ENDED_WELL, errorOutput: "boros: A folder was not removed.\n" });
    expect(bench.calls.slice(1)).toStrictEqual(said("stopped 1 under way"));
  });
});

describe("boros quota", () => {
  it("says how much of its plan each runtime used", async () => {
    const bench = benchOfTest();
    const runtime = RuntimeNameSchema.parse("claude");
    const done = await bench.carryOut(["quota", ...bench.ofShop], {
      quotasOf: async () => [{ runtime, kind: "read", windows: [{ name: "5 hours", usedPercent: 41 }] }],
    });
    expect(done).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual(
      bench.callsAroundApplication(["quotasOf", bench.app], ...said("claude  5 hours  41% used")),
    );
  });
});

describe("boros report", () => {
  it("says the report of all the days of the project, line by line, when no days are named", async () => {
    const bench = benchOfTest();
    expect(await bench.carryOut(["report", ...bench.ofShop], { reportOn })).toEqual(ENDED_WELL);
    const lines = bench.calls.filter(isLineOfOutput);
    expect(bench.calls).toStrictEqual(
      bench.callsAroundApplication(["reportOn", bench.app, SHOP, undefined], ...lines),
    );
    expect(lines.slice(0, 1)).toEqual(said("streams   0: 0 merged, 0 under way, 0 parked"));
    expect(lines.slice(-1)).toEqual(said("spent     0 tokens, $0.00"));
  });

  it("says the report over the days named as one line of JSON with --json", async () => {
    const bench = benchOfTest();
    const report = await reportOn(bench.app, SHOP);
    const done = await bench.carryOut(["report", "--days", "7", "--json", ...bench.ofShop], {
      reportOn: async () => report,
    });
    expect(done).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual(
      bench.callsAroundApplication(["reportOn", bench.app, SHOP, 7], ...said(JSON.stringify(report))),
    );
  });
});

describe("boros summary", () => {
  it("says the summary of the last day of the project, line by line, when no days are named", async () => {
    const bench = benchOfTest();
    expect(await bench.carryOut(["summary", ...bench.ofShop], { summaryOver })).toEqual(ENDED_WELL);
    const lines = bench.calls.filter(isLineOfOutput);
    expect(bench.calls).toStrictEqual(
      bench.callsAroundApplication(["summaryOver", bench.app, SHOP, 1], ...lines),
    );
    expect(lines.slice(0, 1)).toEqual(
      said("summary of 1970-01-01T00:00:00.000Z to 1970-01-01T00:00:01.000Z"),
    );
    expect(lines.slice(-1)).toEqual(said("consumed: 0 tokens, $0.00, in 0 sessions"));
  });

  it("says the summary over the days named as one line of JSON with --json", async () => {
    const bench = benchOfTest();
    const summary = await summaryOver(bench.app, SHOP, 1);
    const done = await bench.carryOut(["summary", "--days", "7", "--json", ...bench.ofShop], {
      summaryOver: async () => summary,
    });
    expect(done).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual(
      bench.callsAroundApplication(["summaryOver", bench.app, SHOP, 7], ...said(JSON.stringify(summary))),
    );
  });

  it("says the signals as they are with --json, also what a gate printed to command a terminal", async () => {
    const bench = benchOfTest();
    const signals = [
      {
        kind: "refused_test_file",
        streams: { count: 3, named: ["a", "b", "c"] },
        path: "\u001b[2Ja.test.ts",
      },
    ];
    const signalsLeftOut = [{ kind: "refused_test_file", count: 1 }];
    const summary = WorkSummarySchema.parse({
      ...(await summaryOver(bench.app, SHOP, 1)),
      signals,
      signalsLeftOut,
    });
    await bench.carryOut(["summary", "--json", ...bench.ofShop], { summaryOver: async () => summary });
    const [line] = bench.calls.filter(isLineOfOutput);
    expect(JSON.parse(String(line?.[1]))).toMatchObject({ signals, signalsLeftOut });
  });

  it("says the daily readings as they were recorded with --json, whole and with what the terminal is spared", async () => {
    const bench = benchOfTest();
    const signals = [
      { kind: "refused_test_file", streams: { count: 1, named: ["books"] }, path: "a.test.ts" },
    ];
    const days = { since: 1_000, until: 2_000 };
    const quote = `\u001b[2J${"The disk is full.\n".repeat(MAX_SUMMARY_CHARS)}`;
    const readings = [
      { kind: "quiet", ...days, known: 2 },
      {
        kind: "read",
        ...days,
        known: 1,
        signals,
        findings: [finding({ streams: ["books"], signals, quote })],
        unexplained: signals,
      },
    ];
    const summary = WorkSummarySchema.parse({ ...(await summaryOver(bench.app, SHOP, 1)), readings });
    await bench.carryOut(["summary", "--json", ...bench.ofShop], { summaryOver: async () => summary });
    const [line] = bench.calls.filter(isLineOfOutput);
    expect(JSON.parse(String(line?.[1])).readings).toStrictEqual(readings);
  });
});

it.each(["report", "summary"])(
  "refuses days that are wrong to %s, and opens no installation",
  async (command) => {
    const bench = benchOfTest();
    const done = await bench.carryOut([command, "--days", "0", ...bench.ofShop]);
    expect(done).toEqual({
      code: 2,
      errorOutput: "",
      errorOutputOfProcess: "boros: days: a number of days is a whole number from 1 to 3650\n",
    });
    expect(bench.calls).toEqual([]);
  },
);
