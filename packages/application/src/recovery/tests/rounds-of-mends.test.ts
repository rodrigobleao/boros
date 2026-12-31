import { describe, expect, it } from "vitest";
import { describeWhyMendWentWhole, type WhyMendWentWhole } from "../../briefs/failures-told.ts";
import { historyOfBodies } from "../../testing/stored.ts";
import { listRoundsOfWork } from "../rounds.ts";

const planned = {
  type: "StreamPlanned",
  intent: "a request",
  plan: [{ title: "Add the price", instructions: "Do it." }],
};
const runStarted = { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake", model: "coder" } };
const shortMendOpened = (...numbers: number[]) => ({
  type: "ShortMendOpened",
  commit: "a".repeat(40),
  lines: numbers.map((line) => ({ path: "src/a.ts", line, wrong: "`<=` for `<`" })),
});

describe("the mend of a refusal, in the round of its run", () => {
  it.each([
    [shortMendOpened(3), "No test noticed a wrong change at 1 line, few enough for tests alone to mend."],
    [shortMendOpened(3, 4), "No test noticed a wrong change at 2 lines, few enough for tests alone to mend."],
    [
      { type: "MendWent", way: { kind: "short" } },
      "Tests alone mended what the checks had refused, and every wrong change was noticed then.",
    ],
    [
      { type: "MendWent", way: { kind: "whole", why: { kind: "still_unnoticed" } } },
      "The refusal of the whole change is mended with every check again: a wrong change is still unnoticed.",
    ],
  ])("is told for %o", (event, told) => {
    const history = historyOfBodies("books", [
      [1, planned],
      [2, runStarted],
      [3, event],
    ]);
    const rounds = listRoundsOfWork(history, { pathsOfLastSeals: new Map(), standing: new Set() });
    expect(rounds.map(({ lines }) => lines)).toEqual([[told]]);
  });
});

const WORDS: readonly (readonly [WhyMendWentWhole, string])[] = [
  [{ kind: "turned_off" }, "the policy turns the short way off"],
  [
    { kind: "too_many_lines", count: 9, limit: 5 },
    "no test noticed a wrong change at 9 lines, and the policy allows 5",
  ],
  [{ kind: "round_owed" }, "it was refused in the round that an earlier short mend left owed"],
  [{ kind: "not_alone" }, "another check did not pass either"],
  [{ kind: "unreadable" }, "the lines could not be read from the refusal"],
  [{ kind: "not_only_tests" }, "it touched a file that is no test"],
  [{ kind: "loosens_test" }, "it took away or loosened a test that was there"],
  [{ kind: "still_unnoticed" }, "a wrong change is still unnoticed"],
  [{ kind: "could_not_be_tried" }, "it could not be tried on this machine"],
];

describe("why a mend went the whole way", () => {
  it.each(WORDS)("is said in words for %o", (why, words) => {
    expect(describeWhyMendWentWhole(why)).toBe(words);
  });
});

it("the round that a short mend put off is named as one of the whole change, and says that the remote passed it", () => {
  const history = historyOfBodies("books", [
    [1, planned],
    [2, { type: "OwedRoundAwaited" }],
    [3, { type: "GatesPassed", purpose: "change", remote: true }],
  ]);
  const rounds = listRoundsOfWork(history, { pathsOfLastSeals: new Map(), standing: new Set() });
  expect(rounds).toEqual([
    {
      title:
        "The checks at the project's remote, asked of the whole change before the trunk, since a mend by tests alone had put them off",
      lines: ["The checks at the project's remote passed the whole change."],
    },
  ]);
});
