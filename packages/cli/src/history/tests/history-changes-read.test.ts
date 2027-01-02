import { describe, expect, it } from "vitest";
import { COMMIT, CONSUMED, listed, USAGE } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

const WHEN = "2023-11-14T22:14:20.000Z  ";
const passed = { type: "ReviewPassed", round: 2, usage: USAGE };
const failed = { type: "ReviewFailed", round: 1, why: "no verdict\ncame", usage: USAGE };
const rejected = {
  type: "ReviewRejected",
  round: 3,
  usage: USAGE,
  findings: [{ path: "src/a.ts", line: 10, problem: "leaks a handle", evidence: "x" }],
};

const READINGS = [
  ["names no reading", {}, ""],
  ["read the whole change", { changeRead: { kind: "whole" } }, ", of the whole change"],
  [
    "read what changed since an approval",
    { changeRead: { kind: "since_approval", approved: COMMIT } },
    ", of what changed since the approved commit 0123456789",
  ],
  ["read the joined places", { changeRead: { kind: "joined_places" } }, ", of the joined places"],
] as const;

describe("the line of a review that ended, in the history of a stream", () => {
  it.each(READINGS)("is whole when the review %s", (_what, field, reading) => {
    const lineOf = (body: object) => historyLines(listed([{ ...body, ...field }]));
    expect(lineOf(passed)).toEqual([`${WHEN}review passed, round 2${reading}${CONSUMED}`]);
    expect(lineOf(rejected)).toEqual([
      `${WHEN}review rejected, round 3${reading}: src/a.ts:10 leaks a handle${CONSUMED}`,
    ]);
    expect(lineOf(failed)).toEqual([`${WHEN}review failed, round 1${reading}: no verdict came${CONSUMED}`]);
  });
});
