import { expect, it } from "vitest";
import {
  CHECKS_AWAITED_ON_TOP,
  COMMIT_ON_TOP,
  logWithBothRounds,
  SAID_BY_CHECKS,
  SAID_BY_LAST_GATES,
} from "../../testing/both-rounds.ts";
import { PROJECT_WITH_ENTRY_GATE } from "../../testing/entry-gates.ts";
import { stream } from "../../testing/requests.ts";
import { recordTextOf } from "../change-text.ts";

const BY_CHECKS = [
  `- The gates of the project that passed at the commit ${COMMIT_ON_TOP}: \`tests\`.`,
  "- The checks at its remote: passed.",
];
const BY_LAST_GATES = `- The last gates before the trunk, which no sandbox held, that passed at the commit ${COMMIT_ON_TOP}: \`sandbox\`.`;
const TIER = ["- Risk tier: T0. `Only text.`", "- Review by another model: none, at this tier."];

function whatJudgedChangeAfter(...bodies: readonly object[]): string[] {
  const { body } = recordTextOf(PROJECT_WITH_ENTRY_GATE, stream, logWithBothRounds(...bodies));
  return (body.split("What judged it:\n\n")[1]?.split("\n\n")[0] ?? "").split("\n");
}

const checks = SAID_BY_CHECKS.passed;
const lastGates = SAID_BY_LAST_GATES.passed;

it.each([
  ["the checks at the remote", [checks, lastGates]],
  ["the last gates before the trunk", [lastGates, checks]],
])(
  "the pull request names both that judged the change at the same time, when %s passed first",
  (_who, passes) => {
    expect(whatJudgedChangeAfter(...passes)).toEqual([...BY_CHECKS, BY_LAST_GATES, ...TIER]);
  },
);

it("the pull request names both when its text is made again, once the log says where it is seen", () => {
  const recorded = { type: "ChangeRecorded", record: { address: "https://forge.test/shop/pull/7" } };
  const expected = [...BY_CHECKS, BY_LAST_GATES, ...TIER];
  expect(whatJudgedChangeAfter(lastGates, checks, recorded)).toEqual(expected);
  expect(whatJudgedChangeAfter(checks, lastGates, recorded)).toEqual(expected);
});

it("the pull request names no last gates that have not passed yet", () => {
  expect(whatJudgedChangeAfter(checks)).toEqual([...BY_CHECKS, ...TIER]);
});

it("the pull request names no last gates that passed an earlier commit", () => {
  const rebased = { type: "StreamRebased", head: "c".repeat(40) };
  expect(whatJudgedChangeAfter(lastGates, rebased, CHECKS_AWAITED_ON_TOP, checks)).toEqual([
    ...BY_CHECKS,
    ...TIER,
  ]);
});
