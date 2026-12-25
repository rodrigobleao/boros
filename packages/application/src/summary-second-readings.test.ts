import { InstantSchema, NO_USAGE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "./run.ts";
import { summaryOf, WorkSummarySchema } from "./summary.ts";
import { handClock } from "./testing/clocks.ts";
import { testApplication } from "./testing/fakes.ts";
import { historyOf, oneStep, plan } from "./testing/requests.ts";
import {
  changeOfNamedTier,
  DEFECT,
  findDefectsIn,
  PROJECT_WITH_ISSUES,
  READ_AGAIN_POLICY,
  SECOND_READER,
  workUntilReadingIsAsked,
} from "./testing/second-readings.ts";
import { historyOfBodies, planned } from "./testing/stored.ts";

const at = (ms: number) => InstantSchema.parse(ms);
const SINCE = at(5_000);
const UNTIL = at(9_000);
const commit = "a".repeat(40);
const route = { runtime: "third-family", model: "reader" };
const findings = [DEFECT, { ...DEFECT, line: 40 }];
const place = { address: "https://forge.test/shop/issues/9", number: 9 };

const assessed = {
  type: "ChangeAssessed",
  head: commit,
  tier: "T3",
  because: "It holds a key.",
  files: 1,
  lines: 1,
};
const asked = { type: "SecondReadingAsked", head: commit, tier: "T3", route };
const merged = { type: "StreamMerged", commit };
const postponed = {
  type: "SecondReadingPostponed",
  runtime: "third-family",
  until: 8_000,
  why: "out of quota",
  usage: NO_USAGE,
};
const recorded = (verdict: object) => ({ type: "SecondReadingRecorded", verdict });
const noDefect = recorded({ kind: "no_defect_found" });
const defects = recorded({ kind: "defects_found", findings });
const reported = (report: object) => ({ type: "DefectsReported", report });

type Told = readonly (readonly [number, unknown])[];

const upToTrunk: Told = [
  [1_000, planned()],
  [2_000, assessed],
];
const readAgain: Told = [...upToTrunk, [3_000, asked], [3_000, merged]];

function secondReadingsOf(...histories: readonly (readonly [string, Told])[]) {
  const stored = histories.map(([stream, told]) => historyOfBodies(stream, told));
  return summaryOf(stored, SINCE, UNTIL).secondReadings;
}

const books = { stream: "books", intent: "Sell books", commit, tier: "T3" };

describe("the second readings in the summary of a window", () => {
  it.each([
    [
      "no defect found",
      [...readAgain, [6_000, noDefect]],
      { route, verdict: { kind: "no_defect_found" }, at: 6_000 },
    ],
    [
      "defects that are not reported yet, counted and with each finding",
      [...readAgain, [6_000, defects]],
      { route, verdict: { kind: "defects_found", count: 2, findings }, at: 6_000 },
    ],
    [
      "defects told in an issue, also when that was after the reading",
      [...readAgain, [6_000, defects], [7_000, reported({ kind: "issue", place })]],
      {
        route,
        verdict: { kind: "defects_found", count: 2, findings },
        defectsReport: { kind: "issue", place },
        at: 6_000,
      },
    ],
    [
      "defects that another stream mends",
      [...readAgain, [6_000, defects], [6_000, reported({ kind: "request", stream: "improve-mend-books" })]],
      {
        route,
        verdict: { kind: "defects_found", count: 2, findings },
        defectsReport: { kind: "request", stream: "improve-mend-books" },
        at: 6_000,
      },
    ],
    [
      "no verdict, and why",
      [...readAgain, [6_000, recorded({ kind: "no_verdict", why: "It crashed." })]],
      { route, verdict: { kind: "no_verdict", why: "It crashed." }, at: 6_000 },
    ],
    [
      "that no other route was left, with no route",
      [...upToTrunk, [6_000, recorded({ kind: "no_other_route" })], [6_000, merged]],
      { verdict: { kind: "no_other_route" }, at: 6_000 },
    ],
    [
      "that it waits, from when it was asked, also when that was before the window and it was put off",
      [...readAgain, [6_000, postponed]],
      { route, verdict: { kind: "waiting" }, at: 3_000 },
    ],
  ] satisfies readonly (readonly [string, Told, object])[])("say %s", (_what, told, expected) => {
    const summary = summaryOf([historyOfBodies("books", told)], SINCE, UNTIL);
    expect(summary.secondReadings).toEqual([{ ...books, ...expected }]);
    const sent: unknown = JSON.parse(JSON.stringify(summary));
    expect(WorkSummarySchema.parse(sent)).toEqual(summary);
  });

  it.each([
    ["at its first instant", 5_000, ["no_defect_found"]],
    ["at its last instant", 9_000, ["no_defect_found"]],
    ["just before it, which an earlier summary told", 4_999, []],
    ["just after it, which was waiting when it ended", 9_001, ["waiting"]],
  ])("hold to the window one recorded %s", (_when, recordedAt, kinds) => {
    const told = secondReadingsOf(["books", [...readAgain, [recordedAt, noDefect]]]);
    expect(told.map(({ verdict }) => verdict.kind)).toEqual(kinds);
  });

  it("leave out a stream that merged with no second reading, one asked after the window and one not merged", () => {
    const plain: Told = [...upToTrunk, [6_000, merged]];
    const later: Told = [...upToTrunk, [9_001, asked], [9_001, merged]];
    expect(secondReadingsOf(["plain", plain], ["later", later], ["working", upToTrunk])).toEqual([]);
  });

  it.each([
    ["the merge", [...upToTrunk, [6_000, asked]]],
    [
      "the tier of the change",
      [
        [1_000, planned()],
        [6_000, asked],
        [6_000, merged],
      ],
    ],
  ] satisfies readonly (readonly [string, Told])[])("leave out a log that lacks %s", (_what, told) => {
    expect(secondReadingsOf(["books", told])).toEqual([]);
  });

  it("are in the order of their instants, whatever the order of the streams", () => {
    const told = secondReadingsOf(
      ["last", [...readAgain, [8_000, noDefect]]],
      ["waiting", readAgain],
      ["first", [...readAgain, [6_000, noDefect]]],
    );
    expect(told.map(({ stream }) => stream)).toEqual(["waiting", "first", "last"]);
  });

  it("are read as none from a summary that was written before they were listed", () => {
    const { secondReadings: _none, ...older } = summaryOf([], SINCE, UNTIL);
    expect(WorkSummarySchema.parse(older).secondReadings).toEqual([]);
  });

  it.each([0, 1.5])("are not read when they count %s defects", (count) => {
    const empty = summaryOf([], SINCE, UNTIL);
    const withCount = (counted: number) => ({
      ...empty,
      secondReadings: [
        { ...books, route, verdict: { kind: "defects_found", count: counted, findings }, at: 6_000 },
      ],
    });
    expect(WorkSummarySchema.safeParse(withCount(1)).success).toBe(true);
    expect(WorkSummarySchema.safeParse(withCount(count)).success).toBe(false);
  });

  it("tell a change that boros let in by itself as waiting, and then what its second reader found and where that went", async () => {
    const stream = StreamIdSchema.parse("books");
    const app = testApplication({
      policy: READ_AGAIN_POLICY,
      clock: handClock(6_000),
      project: PROJECT_WITH_ISSUES,
    });
    app.world.onChange = changeOfNamedTier;
    findDefectsIn(app.world, stream);
    await plan(app, stream, oneStep);
    await workUntilReadingIsAsked(app, stream);
    const secondReadings = async () => summaryOf([await historyOf(app, stream)], SINCE, UNTIL).secondReadings;

    const told = { stream, intent: "Sell books", commit: app.world.trunk, tier: "T2", route: SECOND_READER };
    expect(await secondReadings()).toEqual([{ ...told, verdict: { kind: "waiting" }, at: 6_000 }]);
    await runUntilIdle(app);
    expect(await secondReadings()).toMatchObject([
      {
        ...told,
        verdict: { kind: "defects_found", count: 1, findings: [DEFECT] },
        defectsReport: { kind: "issue" },
      },
    ]);
  });
});
