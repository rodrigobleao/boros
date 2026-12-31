import { reportOn, runUntilIdle, summaryOver, WorkSummarySchema } from "@boros/application";
import {
  carryingAtMost,
  handClock,
  oneStep,
  plan,
  stream,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
  twoSteps,
  workUntilFirstPartRuns,
} from "@boros/application/testing";
import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { summaryLines } from "../../reports/summary.ts";
import { ENDED_WELL, useCommandLineBench } from "../../testing/command-line-bench.ts";
import { overview, reportLines } from "../commands.ts";
import { listLinesOfProjectStatus } from "../status.ts";

const benchOfTest = useCommandLineBench();

const DIVIDED_AT_MS = 5_000;
const DIVIDED = "shop  divided in 3 parts, each a stream of its own: shop-1; shop-2; shop-3  (1 session, ";
const DIVISION_IN_SUMMARY = [
  "divided into streams of their own, which is no failure:",
  "  shop (Sell books in the shop.)  at 1970-01-01T00:00:05.000Z in 3 parts: shop-1; shop-2; shop-3",
];

async function divideWithFirstPartAtWork() {
  const app = testApplication({ clock: handClock(DIVIDED_AT_MS), policy: carryingAtMost(1) });
  const { finish } = await workUntilFirstPartRuns(app);
  return { app, finish };
}

async function mergeFiveCosting(app: TestApplication, steps: typeof twoSteps, usdOfEachRun: number) {
  app.world.usage = { ...app.world.usage, costMicroUsd: usdOfEachRun * 1_000_000 };
  for (const number of [1, 2, 3, 4, 5]) {
    await plan(app, StreamIdSchema.parse(`earlier-${steps.length}-${number}`), steps);
  }
  await runUntilIdle(app);
}

async function sectionOfDivided(app: TestApplication): Promise<string[]> {
  const lines = summaryLines(await summaryOver(app, TEST_PROJECT, 1));
  const start = lines.findIndex((line) => line.startsWith("divided "));
  const end = lines.findIndex((line) => line.startsWith("taken for granted "));
  return lines.slice(start, end);
}

describe("boros status, of a request that was divided", () => {
  it("names its parts in order while they are under way, says of each which part it is, and counts only them", async () => {
    const { app, finish } = await divideWithFirstPartAtWork();
    const lines = await listLinesOfProjectStatus(app, TEST_PROJECT);
    expect(lines).toHaveLength(5);
    expect(lines[0]).toBe("3 under way, 0 merged in the last 24 hours");
    expect(lines[1]?.startsWith(DIVIDED)).toBe(true);
    expect(lines[2]).toMatch(/^shop-1 {2}running, step 1 of 1, attempt 1 {2}part 1 of 3 of shop {2}/);
    expect(lines[3]).toMatch(/^shop-2 {2}ready, step 1 of 1, attempt 1 {2}part 2 of 3 of shop {2}/);
    expect(lines[4]).toMatch(/^shop-3 {2}ready, step 1 of 1, attempt 1 {2}part 3 of 3 of shop {2}/);
    await finish();
  });

  it("counts the steps that a part holds, and forecasts it from the streams of as many steps", async () => {
    const app = testApplication({ policy: carryingAtMost(2) });
    await mergeFiveCosting(app, twoSteps, 3);
    await mergeFiveCosting(app, oneStep, 1);
    const { finish } = await workUntilFirstPartRuns(app);
    const lines = await listLinesOfProjectStatus(app, TEST_PROJECT);
    const linesOfParts = lines.filter((line) => /^shop-[0-9]/.test(line));
    expect(linesOfParts).toHaveLength(2);
    expect(linesOfParts[0]).toMatch(/^shop-1 {2}running, step 1 of 2, attempt 1 {2}part 1 of 2 of shop {2}/);
    expect(linesOfParts[0]).toMatch(/, forecast \$6\.00$/);
    expect(linesOfParts[1]).toMatch(/^shop-2 {2}ready, step 1 of 1, attempt 1 {2}part 2 of 2 of shop {2}/);
    expect(linesOfParts[1]).toMatch(/, forecast \$1\.00$/);
    await finish();
  });

  it("still names them once they merged, with nothing under way", async () => {
    const { app, finish } = await divideWithFirstPartAtWork();
    await finish();
    const lines = await listLinesOfProjectStatus(app, TEST_PROJECT);
    expect(lines).toHaveLength(5);
    expect(lines[0]).toBe("0 under way, 3 merged in the last 24 hours");
    expect(lines[1]?.startsWith(DIVIDED)).toBe(true);
    for (const number of [1, 2, 3]) {
      expect(lines[1 + number]).toMatch(
        new RegExp(`^shop-${number}  merged at [0-9a-z]+  part ${number} of 3 of shop  \\(`),
      );
    }
  });

  it("says of a stream that was carried whole nothing of parts", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    await plan(app, stream, oneStep);
    const [line] = await overview(app);
    expect(line).toMatch(/^stream-1 {2}ready, step 1 of 1, attempt 1 {2}\$0\.00 spent, /);
  });
});

describe("boros summary, of a request that was divided", () => {
  it("lists it with its intent, its parts and when, while the parts are under way and once they merged", async () => {
    const { app, finish } = await divideWithFirstPartAtWork();
    expect(await sectionOfDivided(app)).toEqual(DIVISION_IN_SUMMARY);
    expect(summaryLines(await summaryOver(app, TEST_PROJECT, 1))).toContain("stopped: nothing");
    await finish();
    expect(await sectionOfDivided(app)).toEqual(DIVISION_IN_SUMMARY);
    expect(summaryLines(await summaryOver(app, TEST_PROJECT, 1))).toContain("stopped: nothing");
  });

  it("answers the same list to a program that asks for JSON", async () => {
    const bench = benchOfTest();
    const { finish } = await workUntilFirstPartRuns({ ...bench.app, policy: carryingAtMost(1) });
    const printed = async () => {
      bench.calls.splice(0);
      const done = await bench.carryOut(["summary", "--json", ...bench.ofShop], { summaryOver });
      expect(done).toEqual(ENDED_WELL);
      const [line] = bench.calls.filter(([part]) => part === "output");
      return WorkSummarySchema.parse(JSON.parse(String(line?.[1])));
    };
    const division = {
      stream: "shop",
      intent: "Sell books in the shop. Refs #7.",
      parts: ["shop-1", "shop-2", "shop-3"],
      at: expect.any(Number),
    };
    expect(await printed()).toMatchObject({ divided: [division], merged: [], stopped: [] });
    await finish();
    const { divided, merged, stopped } = await printed();
    expect(divided).toEqual([division]);
    expect(merged.map((each) => each.stream)).toEqual(["shop-1", "shop-2", "shop-3"]);
    expect(stopped).toEqual([]);
  });

  it("lets what was asked neither command the terminal nor add a line", async () => {
    const empty = await summaryOver(testApplication({}), TEST_PROJECT, 1);
    const divided = [
      { stream: "maps", intent: "Sell \u001b[2Jmaps\u0007 here.\nstopped: x", parts: ["a", "b"], at: 6_000 },
      { stream: "pens", parts: ["pens-1", "pens-2", "pens-3"], at: 7_000 },
    ];
    const lines = summaryLines(WorkSummarySchema.parse({ ...empty, divided }));
    expect(lines.slice(7, 10)).toEqual([
      "divided into streams of their own, which is no failure:",
      "  maps (Sell maps here.)  at 1970-01-01T00:00:06.000Z in 2 parts: a; b",
      "  pens  at 1970-01-01T00:00:07.000Z in 3 parts: pens-1; pens-2; pens-3",
    ]);
  });
});

describe("boros report, of a request that was divided", () => {
  it("counts it as divided, apart from the ones under way and the ones that were parked", async () => {
    const { app, finish } = await divideWithFirstPartAtWork();
    expect(reportLines(await reportOn(app, TEST_PROJECT))[0]).toBe(
      "streams   4: 0 merged, 3 under way, 1 divided, 0 parked",
    );
    await finish();
    expect(reportLines(await reportOn(app, TEST_PROJECT))[0]).toBe(
      "streams   4: 3 merged, 0 under way, 1 divided, 0 parked",
    );
  });
});
