import { describe, expect, it } from "vitest";
import { MAX_PATH_CHARS } from "../../plan/path-pattern.ts";
import {
  MAX_LINES_WITH_UNNOTICED_CHANGES,
  MAX_WRONG_AT_LINE_CHARS,
  UnnoticedChangesSchema,
} from "../../plan/unnoticed.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  approved,
  checkingWholeChange,
  ONE_STEP,
  passedHere,
  planned,
  ran,
  rebasedAs,
  reviewing,
  start,
  told,
} from "../../testing/telling.ts";
import { commitNumber } from "../../testing/walk.ts";
import { StreamCommandSchema } from "../commands.ts";
import { StreamEventSchema } from "../events.ts";

const LINE = { path: "src/price.ts", line: 12, wrong: "`round();` left out" };
const unnoticedChanges = { kind: "lines", lines: [LINE] };
const refusal = { gate: "mutation", detail: "1 went unnoticed." };
const reportOf = (more: object) => ({
  type: "ReportGates",
  ask: 1,
  outcome: { kind: "failed", ...refusal, certain: true, ...more },
});

const ROUNDS = [
  {
    purpose: "step",
    judged: told(TEST_POLICY, planned(TEST_POLICY, ONE_STEP), start, ran, passedHere).after,
  },
  { purpose: "change", judged: checkingWholeChange(TEST_POLICY) },
  {
    purpose: "integration",
    judged: told(TEST_POLICY, reviewing(), approved, rebasedAs(commitNumber(9)), passedHere).after,
  },
] as const;

describe.each(ROUNDS)("the unnoticed wrong changes of a refusal for the $purpose", ({ purpose, judged }) => {
  it("are kept with the refusal, and open a short mend at most, with nothing else changed", () => {
    const withLines = told(TEST_POLICY, judged, reportOf({ unnoticedChanges }));
    const without = told(TEST_POLICY, judged, reportOf({}));
    const kept = { type: "GatesFailed", purpose, ...refusal };
    expect(withLines.events[0]).toStrictEqual({ ...kept, unnoticedChanges });
    expect(without.events[0]).toStrictEqual(kept);
    const opened = withLines.events.filter(({ type }) => type === "ShortMendOpened");
    const commit = "head" in judged ? judged.head : undefined;
    expect(opened).toStrictEqual(
      purpose === "step" ? [] : [{ type: "ShortMendOpened", commit, lines: [LINE] }],
    );
    expect(withLines.events.slice(1 + opened.length)).toStrictEqual(without.events.slice(1));
    expect({ ...withLines.after, openMend: undefined }).toStrictEqual({
      ...without.after,
      openMend: undefined,
    });
  });
});

describe("what a refusal says of the unnoticed wrong changes", () => {
  const most = MAX_LINES_WITH_UNNOTICED_CHANGES;
  const linesOf = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ ...LINE, line: index + 1 }));

  it.each([
    ["one line", unnoticedChanges],
    ["as many lines as the log holds", { kind: "lines", lines: linesOf(most) }],
    ["the longest path", { kind: "lines", lines: [{ ...LINE, path: "p".repeat(MAX_PATH_CHARS) }] }],
    [
      "the longest wrong",
      { kind: "lines", lines: [{ ...LINE, wrong: "w".repeat(MAX_WRONG_AT_LINE_CHARS) }] },
    ],
    ["the first line of a file", { kind: "lines", lines: [{ ...LINE, line: 1 }] }],
    ["one line more than the log holds, by their number", { kind: "too_many_lines", count: most + 1 }],
    ["that another check did not pass", { kind: "not_alone" }],
    ["that the lines cannot be read", { kind: "unreadable" }],
  ])("may be %s, in the report and in the log", (_what, said) => {
    expect(UnnoticedChangesSchema.parse(said)).toStrictEqual(said);
    const report = reportOf({ unnoticedChanges: said });
    expect(StreamCommandSchema.parse(report)).toStrictEqual(report);
    const event = { type: "GatesFailed", purpose: "change", ...refusal, unnoticedChanges: said };
    expect(StreamEventSchema.parse(event)).toStrictEqual(event);
  });

  it.each([
    ["no line", { kind: "lines", lines: [] }],
    ["more lines than the log holds", { kind: "lines", lines: linesOf(most + 1) }],
    ["a line with no path", { kind: "lines", lines: [{ ...LINE, path: "" }] }],
    ["a path too long", { kind: "lines", lines: [{ ...LINE, path: "p".repeat(MAX_PATH_CHARS + 1) }] }],
    ["a line with the number zero", { kind: "lines", lines: [{ ...LINE, line: 0 }] }],
    ["a part of a line", { kind: "lines", lines: [{ ...LINE, line: 1.5 }] }],
    ["a line of which nothing is said", { kind: "lines", lines: [{ ...LINE, wrong: "" }] }],
    [
      "a wrong too long",
      { kind: "lines", lines: [{ ...LINE, wrong: "w".repeat(MAX_WRONG_AT_LINE_CHARS + 1) }] },
    ],
    ["a number of lines that the log holds", { kind: "too_many_lines", count: most }],
    ["a part of a line more", { kind: "too_many_lines", count: most + 1.5 }],
    ["a kind that is not known", { kind: "other" }],
  ])("is never %s", (_what, said) => {
    expect(StreamCommandSchema.safeParse(reportOf({ unnoticedChanges: said })).success).toBe(false);
  });
});
