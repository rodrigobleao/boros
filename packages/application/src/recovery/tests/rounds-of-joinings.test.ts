import { expect, it } from "vitest";
import { historyOfBodies } from "../../testing/stored.ts";
import { listRoundsOfWork } from "../rounds.ts";

const [HEAD, FROM, ONTO] = ["a", "b", "c"].map((letter) => letter.repeat(40));
const COMMITS = { head: HEAD, from: FROM, onto: ONTO };
const planned = { type: "StreamPlanned", intent: "Sell", plan: [{ title: "One", instructions: "Do it." }] };
const joined = { type: "ClashJoined", ...COMMITS, files: { count: 2, paths: ["a.ts", "b.ts"] } };
const reviewAsked = { type: "JoinedReviewAsked", reviewer: { runtime: "claude" }, next: "trunk" };
const finding = { path: "a.ts", problem: "The price is read too early.", evidence: "It is 0." };
const TITLE_OF_JOINING =
  "The committed change clashed with the trunk in 2 files, where no line was changed by both, so a program joined the two, and the commits of the change have other names since";
const TITLE_OF_REVIEW =
  "A review of the joined places alone, asked once the gates of this machine passed the joined work";

function lastRoundAfter(...bodies: unknown[]) {
  const history = historyOfBodies(
    "stream-1",
    [planned, ...bodies].map((body, index): [number, unknown] => [index + 1, body]),
  );
  return listRoundsOfWork(history, { pathsOfLastSeals: new Map(), standing: new Set() }).at(-1);
}

const undone = (refusal: object) => ({ type: "JoiningUndone", ...COMMITS, refusal });

it("the rounds of a work tell a joining, and what a gate said when it was undone", () => {
  const byGate = undone({ kind: "gate", gate: "tests", detail: "1 failed" });
  const round = lastRoundAfter(joined, byGate);
  expect(round?.title).toBe(TITLE_OF_JOINING);
  expect(round?.lines).toEqual([
    "The joining was undone, and the change is what it was before it. The check tests refused the work. The end of what it printed:\n1 failed",
  ]);
});

it("the rounds of a work tell that a joining was undone since the trunk moved before it was judged", () => {
  expect(lastRoundAfter(joined, undone({ kind: "clashed_again" }))?.lines).toEqual([
    "The joining was undone, and the change is what it was before it, since the trunk moved before it was judged and clashed with the joined work.",
  ]);
});

it("the rounds of a work tell the review of the joined places, and why it undid the joining", () => {
  const rejected = undone({ kind: "review", findings: [finding] });
  expect(lastRoundAfter(joined, reviewAsked, rejected)).toEqual({
    title: TITLE_OF_REVIEW,
    lines: [
      "The joining was undone, and the change is what it was before it, since its review found 1 problem.",
    ],
  });
  const unread = undone({ kind: "no_verdict", why: "The session ended." });
  expect(lastRoundAfter(joined, reviewAsked, unread)?.lines).toEqual([
    "The joining was undone, and the change is what it was before it, since no review of it gave a verdict: The session ended.",
  ]);
});
