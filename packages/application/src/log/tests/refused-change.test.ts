import { expect, it } from "vitest";
import {
  LAST_GATES_AWAITED,
  logOfBodies,
  logWithBothRounds,
  PUT_ON_TOP,
  SAID_BY_CHECKS,
  SAID_BY_LAST_GATES,
} from "../../testing/both-rounds.ts";
import { refusalsNotRepeated, wasLastRefusalAtRemote } from "../refused-change.ts";

const checks = SAID_BY_CHECKS;
const last = SAID_BY_LAST_GATES;

it.each([
  [
    "none, when the other side passed and this one then refused",
    [last.doubted, checks.passed, last.refused],
    [],
  ],
  ["none, when the other side then refused", [checks.doubted, last.refused], []],
  ["it, when both sides passed", [last.doubted, checks.passed, last.passed], [last.doubted]],
  ["none yet, while only the other side passed", [checks.doubted, last.passed], []],
  [
    "that of the side that passed alone, when the other then refused",
    [checks.doubted, last.doubted, last.passed, checks.refused],
    [last.doubted],
  ],
  [
    "both in the order they came, when each side passed in the end",
    [checks.doubted, last.doubted, last.passed, checks.passed],
    [checks.doubted, last.doubted],
  ],
])(
  "of a refusal asked again while both sides judge the change, what did not repeat is %s",
  (_which, said, found) => {
    expect(refusalsNotRepeated(logWithBothRounds(...said)).map(({ body }) => body)).toEqual(found);
  },
);

it("a refusal of the last gates alone still counts as not repeated once the gates pass on a trunk that moved", () => {
  const before = PUT_ON_TOP.slice(0, -1);
  const moved = [{ type: "StreamRebased", head: "c".repeat(40) }, checks.passed];
  const history = logOfBodies(...before, LAST_GATES_AWAITED, last.doubted, ...moved);
  expect(refusalsNotRepeated(history).map(({ body }) => body)).toEqual([last.doubted]);
});

it("no refusal is taken for one of the remote while the checks there are awaited and nothing refused the work", () => {
  expect(wasLastRefusalAtRemote(logWithBothRounds())).toBe(false);
});
