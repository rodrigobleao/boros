import { expect, it } from "vitest";
import { COMMIT, listed } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

const COMMITS = { head: COMMIT, from: "a".repeat(40), onto: "b".repeat(40) };
const REVIEWER = { runtime: "claude", model: "large" };
const undone = (refusal: object) => ({ type: "JoiningUndone", ...COMMITS, refusal });
const findings = [
  { path: "src/a.ts", line: 10, problem: "leaks a\nhandle", evidence: "x" },
  { path: "src/b.ts", problem: "reads too early", evidence: "y" },
];

const linesOf = (...bodies: object[]) => historyLines(listed(bodies)).map((line) => line.split("Z  ").at(-1));

it("tells in the history that a program joined a clash, in which files and between which commits", () => {
  expect(linesOf({ type: "ClashJoined", ...COMMITS, files: { count: 1, paths: ["src/a.ts"] } })).toEqual([
    "clash with the trunk at bbbbbbbbbb joined by a program in 1 file, src/a.ts, from aaaaaaaaaa to 0123456789",
  ]);
});

it.each([
  ["trunk", "the trunk"],
  ["checks", "the checks at the remote"],
  ["checks_and_last_gates", "the checks at the remote and the last gates before the trunk"],
])("tells in the history that the joined places are to be read, and that after %s", (next, shown) => {
  expect(linesOf({ type: "JoinedReviewAsked", reviewer: REVIEWER, next })).toEqual([
    `gates of this machine passed the joined work, a review of the joined places is next, reviewer claude large, and then ${shown}`,
  ]);
});

const UNDONE = "joining at 0123456789 undone, back at aaaaaaaaaa,";

it("tells in the history who undid a joining and why, with what the gate printed", () => {
  const byGate = undone({ kind: "gate", gate: "tests", detail: "1 test failed\nin a.ts" });
  expect(linesOf(byGate)).toEqual([`${UNDONE} refused by gate tests`, "  1 test failed", "  in a.ts"]);
  expect(linesOf(undone({ kind: "review", findings }))).toEqual([
    `${UNDONE} refused by its review: src/a.ts:10 leaks a handle; src/b.ts reads too early`,
  ]);
  expect(linesOf(undone({ kind: "no_verdict", why: "no answer\ncame" }))).toEqual([
    `${UNDONE} its review gave no verdict: no answer came`,
  ]);
  expect(linesOf(undone({ kind: "clashed_again" }))).toEqual([
    `${UNDONE} the trunk moved before it was judged and clashed with it`,
  ]);
});
