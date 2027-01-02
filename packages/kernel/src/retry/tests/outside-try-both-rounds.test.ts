import { describe, expect, it } from "vitest";
import { PolicySchema } from "../../policy/policy.ts";
import type { StreamState } from "../../state/state.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  awaitingBothRounds,
  HEAD_OF_BOTH_ROUNDS as HEAD,
  otherSideOf,
  readBothRounds,
  SIDES,
  type Side,
  toldBy,
} from "../../testing/both-rounds.ts";
import { outsideTry } from "../../testing/outside-tries.ts";
import { refusedAtOnce, stoppedOutside, WHY_STOPPED_OUTSIDE } from "../../testing/refused-work.ts";
import {
  clashed,
  effectsOfTurn,
  passed,
  refusedAtOnceBy,
  refusedByGate,
  saidStop,
  start,
  tellUpToEntryGates,
  told,
} from "../../testing/telling.ts";
import { askOf } from "../../testing/walk.ts";
import { isRefusalThereClashWithTrunk } from "../resume.ts";

const OF_SIDE = {
  checks: { kind: "AwaitChecks", purpose: "integration" },
  "unheld gates": { kind: "RunGates", purpose: "entry" },
} as const;
const PURPOSES = { checks: "integration", "unheld gates": "entry" } as const;

const triedAfterRefusalBy = (side: Side, from: StreamState = awaitingBothRounds()) => {
  const refused = toldBy(side, TEST_POLICY, from, refusedAtOnce).after;
  return told(TEST_POLICY, refused, start, stoppedOutside, outsideTry);
};

const standingIn = (state: StreamState) => {
  const at = state.status === "parked" ? state.at : state;
  return "outsideTries" in at ? at.outsideTries.standing.map(({ refusedBy }) => refusedBy) : undefined;
};

describe.each(SIDES)("a try after the %s refused while the other round was under way", (side) => {
  const other = otherSideOf(side);
  const tried = triedAfterRefusalBy(side);

  it("asks for both rounds again, each under a number of its own, with no run", () => {
    expect(tried.events).toMatchObject([{ outsideTry: { number: 1, asksAgain: "gates" } }]);
    const effects = effectsOfTurn(tried);
    expect(effects).toMatchObject([OF_SIDE.checks, OF_SIDE["unheld gates"]]);
    expect(new Set(effects.map((effect) => "ask" in effect && effect.ask)).size).toBe(2);
    expect(tried.after).toMatchObject({ status: "reverifying", head: HEAD, attempt: 1, doubts: [] });
  });

  it("goes back to both as they were asked, with none of the doubts that either had", () => {
    const from = awaitingBothRounds();
    const oneDoubted = toldBy("unheld gates", TEST_POLICY, from, refusedByGate).after;
    const bothDoubted = toldBy("checks", TEST_POLICY, oneDoubted, refusedByGate).after;
    for (const doubted of [oneDoubted, bothDoubted]) {
      const { after } = triedAfterRefusalBy(side, doubted);
      const { unheld } = readBothRounds(after);
      expect(unheld).toStrictEqual({ ask: askOf(after) + 1, doubts: [], hasPassed: false });
      expect(after).toMatchObject({ awaits: "checks", doubts: [], refusedRound: undefined });
    }
  });

  it.each(SIDES)("goes on to the trunk only once both passed, with the %s first", (first) => {
    const one = toldBy(first, TEST_POLICY, tried.after, passed);
    expect(one.after.status).not.toBe("integrating");
    expect(standingIn(one.after)).toHaveLength(first === side ? 0 : 1);
    const both = toldBy(otherSideOf(first), TEST_POLICY, one.after, passed);
    expect(both.after).toMatchObject({ status: "integrating", head: HEAD });
    expect(standingIn(both.after)).toEqual([]);
  });

  it("parks the stream again when the same gate refuses in that round, and the next try asks for both", () => {
    const again = toldBy(side, TEST_POLICY, tried.after, refusedByGate);
    expect(again.events).toMatchObject([
      { type: "GatesFailed", purpose: PURPOSES[side] },
      { type: "StreamParked", reason: "blocked_outside", detail: WHY_STOPPED_OUTSIDE },
    ]);
    const second = told(TEST_POLICY, again.after, outsideTry);
    expect(effectsOfTurn(second)).toMatchObject([OF_SIDE.checks, OF_SIDE["unheld gates"]]);
  });

  it("takes a refusal of the other round for one of the work, also by a gate of the same name", () => {
    const refused = toldBy(other, TEST_POLICY, tried.after, refusedAtOnceBy("tests"));
    expect(refused.events).toMatchObject([
      { type: "GatesFailed", purpose: PURPOSES[other] },
      { type: "StepRetryGranted", attempt: 2 },
    ]);
  });
});

it.each(SIDES)(
  "a try after the %s refused once the other round had passed asks for that one alone",
  (side) => {
    const otherPassed = toldBy(otherSideOf(side), TEST_POLICY, awaitingBothRounds(), passed).after;
    const tried = triedAfterRefusalBy(side, otherPassed);
    expect(effectsOfTurn(tried)).toMatchObject([OF_SIDE[side]]);
    expect(told(TEST_POLICY, tried.after, passed).after).toMatchObject({ status: "integrating", head: HEAD });
  },
);

it("a clash with the trunk during a try of the last gates is told as a clash, and not as the older refusal", () => {
  const limits = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 2 });
  const tried = told(
    limits,
    tellUpToEntryGates(limits),
    refusedAtOnce,
    start,
    stoppedOutside,
    outsideTry,
  ).after;
  expect(tried).toMatchObject({ status: "proving", attempt: 1 });
  const oneAttempt = PolicySchema.parse({ ...limits, maxAttemptsPerStep: 1 });
  const parked = told(oneAttempt, tried, clashed, saidStop).after;
  if (parked.status !== "parked") throw new Error(parked.status);
  expect(isRefusalThereClashWithTrunk(parked.at)).toBe(true);
});
