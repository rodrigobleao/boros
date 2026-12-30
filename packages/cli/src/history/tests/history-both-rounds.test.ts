import {
  logWithBothRounds,
  SAID_BY_CHECKS,
  SAID_BY_LAST_GATES,
  UP_TO_BOTH_ROUNDS,
} from "@boros/application/testing";
import { expect, it } from "vitest";
import { historyLines } from "../history.ts";

const linesOf = (...bodies: readonly object[]) =>
  historyLines(logWithBothRounds(...bodies))
    .slice(UP_TO_BOTH_ROUNDS.length - 2)
    .map((line) => line.split("Z  ").at(-1));

const NEXT = [
  "gates of this machine passed (integration), the checks at the remote are next",
  "the last gates before the trunk are next",
];

it("tells in the history what each side said of a change that both judge, when the last gates end first", () => {
  const { doubted, refused } = SAID_BY_CHECKS;
  expect(linesOf(SAID_BY_LAST_GATES.passed, doubted, refused)).toEqual([
    ...NEXT,
    "gates passed (entry) at bbbbbbbbbb: sandbox",
    "gates failed (integration), gate static, asked again",
    "  expected 2, got 3",
    "gates failed (integration), gate static",
    "  expected 2, got 3",
  ]);
});

it("tells in the history what each side said of a change that both judge, when the checks end first", () => {
  const { doubted, refused } = SAID_BY_LAST_GATES;
  expect(linesOf(SAID_BY_CHECKS.passed, doubted, refused)).toEqual([
    ...NEXT,
    "gates passed (integration) at bbbbbbbbbb: tests, the checks at the remote",
    "gates failed (entry), gate sandbox, asked again",
    "  no sandbox held it",
    "gates failed (entry), gate sandbox",
    "  no sandbox held it",
  ]);
});
