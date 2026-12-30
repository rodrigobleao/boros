import { reportOf } from "@boros/application";
import { describe, expect, it } from "vitest";
import { reportLines } from "../../commands/commands.ts";
import { COMMIT, listed, USAGE } from "../../testing/stored-events.ts";

const whole = { changeRead: { kind: "whole" } };
const sinceApproval = { changeRead: { kind: "since_approval", approved: COMMIT } };
const passed = { type: "ReviewPassed", round: 1, usage: USAGE };
const failed = { type: "ReviewFailed", round: 1, why: "no verdict came", usage: USAGE };
const rejected = {
  type: "ReviewRejected",
  round: 1,
  usage: USAGE,
  findings: [{ path: "src/books.ts", problem: "It is wrong.", evidence: "The test fails." }],
};

const readingLines = (...bodies: object[]) =>
  reportLines(reportOf([listed([{ type: "StreamOpened", intent: "Sell books" }, ...bodies])])).filter(
    (line) => line.startsWith("readings "),
  );

describe("the reviews of each reading, as a person reads the report", () => {
  it("has a line for each reading, with how its reviews ended, and none for what every event says", () => {
    expect(
      readingLines(
        { ...rejected, ...whole },
        { ...rejected, ...whole },
        { ...rejected, ...whole },
        { ...failed, ...whole },
        { ...failed, ...whole },
        { ...passed, ...whole },
        { ...passed, ...sinceApproval },
      ),
    ).toEqual([
      "readings  6 reviews of the whole change: 1 approved, 3 rejected, 2 with no verdict",
      "readings  1 review of what changed since an approval: 1 approved, 0 rejected, 0 with no verdict",
    ]);
  });

  it("says how many reviews of an older log name no reading, when there is one", () => {
    const none = [
      "readings  0 reviews of the whole change: 0 approved, 0 rejected, 0 with no verdict",
      "readings  0 reviews of what changed since an approval: 0 approved, 0 rejected, 0 with no verdict",
    ];
    expect(readingLines(passed)).toEqual([...none, "readings  1 review whose reading was not recorded"]);
    expect(readingLines(rejected, passed)).toEqual([
      ...none,
      "readings  2 reviews whose reading was not recorded",
    ]);
  });
});
