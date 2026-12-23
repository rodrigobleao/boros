import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { lastFindings } from "./history.ts";
import { historyOfBodies, opened, passed, planned, rejected } from "./testing/stored.ts";

const reviewFailed = {
  type: "ReviewFailed",
  round: 2,
  why: "The reviewer gave no verdict.",
  usage: NO_USAGE,
};
const reviewPostponed = {
  type: "ReviewPostponed",
  round: 2,
  runtime: "fake",
  until: 50,
  why: "The quota is spent.",
  usage: NO_USAGE,
};

/** The paths of the findings that the next review of a stream with these events is handed. */
function handed(...reviews: unknown[]): string[] {
  const history = historyOfBodies("stream-1", [
    [1, opened],
    [2, planned()],
    ...reviews.map((body, index): [number, unknown] => [index + 3, body]),
  ]);
  return lastFindings(history).map((finding) => finding.path);
}

describe("the findings that the next review of a change is handed", () => {
  it("are none when no review read the change yet", () => {
    expect(handed()).toEqual([]);
  });

  it("are those of the rejection that the next review is asked about", () => {
    expect(handed(rejected("src/a.ts"))).toEqual(["src/a.ts"]);
  });

  it("are those of the last rejection, when the change was sent back twice", () => {
    expect(handed(rejected("src/a.ts"), rejected("src/b.ts"))).toEqual(["src/b.ts"]);
  });

  it("are none when a review approved the change after it was sent back", () => {
    expect(handed(rejected("src/a.ts"), passed)).toEqual([]);
  });

  it("are those of a rejection that came after an approval", () => {
    expect(handed(rejected("src/a.ts"), passed, rejected("src/b.ts"))).toEqual(["src/b.ts"]);
  });

  it("stay those of the rejection when a review after it failed or was put off, which settles nothing", () => {
    expect(handed(rejected("src/a.ts"), reviewFailed)).toEqual(["src/a.ts"]);
    expect(handed(rejected("src/a.ts"), reviewPostponed)).toEqual(["src/a.ts"]);
  });
});
