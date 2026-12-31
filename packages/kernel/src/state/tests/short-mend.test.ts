import { describe, expect, it } from "vitest";
import { MAX_LINES_WITH_UNNOTICED_CHANGES } from "../../plan/unnoticed.ts";
import { commitNumber } from "../../testing/walk.ts";
import { StreamCommandSchema } from "../commands.ts";
import { StreamEventSchema } from "../events.ts";

const linesOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ path: "src/price.ts", line: index + 1, wrong: "left out" }));
const opened = (more: object) => ({
  type: "ShortMendOpened",
  commit: commitNumber(1),
  lines: linesOf(1),
  ...more,
});
const went = (way: unknown) => ({ type: "MendWent", way });
const whole = (why: object) => ({ kind: "whole", why });
const REPORTED = ["not_only_tests", "loosens_test", "still_unnoticed", "could_not_be_tried"];
const SAID_OF_REFUSAL = ["turned_off", "not_alone", "unreadable"];

const passed = (mendWent: unknown) => ({
  type: "ReportGates",
  ask: 1,
  outcome: { kind: "passed", mendWent },
});
const passedHere = (mendWent: unknown) => ({ type: "ReportLocalGatesPassed", ask: 1, mendWent });

const isCommand = (command: object) => StreamCommandSchema.safeParse(command).success;
const isEvent = (event: object) => StreamEventSchema.safeParse(event).success;

describe("the events of a mend", () => {
  it.each([
    opened({}),
    opened({ lines: linesOf(MAX_LINES_WITH_UNNOTICED_CHANGES) }),
    went({ kind: "short" }),
    went(whole({ kind: "too_many_lines", count: 1, limit: 1 })),
    ...[...SAID_OF_REFUSAL, ...REPORTED].map((kind) => went(whole({ kind }))),
  ])("are read as they were written: %o", (event) => {
    expect(StreamEventSchema.parse(event)).toStrictEqual(event);
  });

  it.each([
    ["a mend with no line", opened({ lines: [] })],
    ["a mend of more lines than the log holds", opened({ lines: linesOf(21) })],
    ["a mend of no commit", opened({ commit: undefined })],
    ["the whole way with no reason", went({ kind: "whole" })],
    ["a reason that is not known", went(whole({ kind: "other" }))],
    ["too many lines with no numbers", went(whole({ kind: "too_many_lines" }))],
    ["too many lines that are none", went(whole({ kind: "too_many_lines", count: 0, limit: 1 }))],
    ["a part of a line", went(whole({ kind: "too_many_lines", count: 6.5, limit: 5 }))],
    [
      "a limit of none, which is the short way off",
      went(whole({ kind: "too_many_lines", count: 6, limit: 0 })),
    ],
    ["a part of a line as the limit", went(whole({ kind: "too_many_lines", count: 6, limit: 1.5 }))],
  ])("never say %s", (_what, event) => {
    expect(isEvent(event)).toBe(false);
  });
});

describe("what a report that the gates of this machine passed may say of a mend", () => {
  it("is each reason of a mend that was tried, in either report", () => {
    for (const kind of REPORTED) {
      const [both, first] = [passedHere(whole({ kind })), passed(whole({ kind }))];
      expect(StreamCommandSchema.parse(both)).toStrictEqual(both);
      expect(StreamCommandSchema.parse(first)).toStrictEqual(first);
    }
  });

  it("is that it went the short way only when no round at the remote comes next", () => {
    const short = passed({ kind: "short" });
    expect(StreamCommandSchema.parse(short)).toStrictEqual(short);
    expect(isCommand(passedHere({ kind: "short" }))).toBe(false);
  });

  it("is no reason that only the refusal can give", () => {
    for (const why of [
      ...SAID_OF_REFUSAL.map((kind) => ({ kind })),
      { kind: "too_many_lines", count: 6, limit: 5 },
    ]) {
      expect(isCommand(passed(whole(why)))).toBe(false);
      expect(isCommand(passedHere(whole(why)))).toBe(false);
    }
  });
});
