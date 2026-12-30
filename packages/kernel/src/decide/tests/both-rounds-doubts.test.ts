import { describe, expect, it } from "vitest";
import { PolicySchema } from "../../policy/policy.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  awaitingBothRounds,
  numberOf,
  otherSideOf,
  readBothRounds,
  SIDES,
  toldBy,
} from "../../testing/both-rounds.ts";
import {
  effectsOfTurn,
  noAnalysis,
  passed,
  refusedAtOnceBy,
  refusedByGate,
  told,
} from "../../testing/telling.ts";

const REFUSAL = { gate: "tests", detail: "1 failed" };
const PURPOSE_OF = { checks: "integration", "unheld gates": "entry" } as const;
const twoReruns = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 2 } });
const oneAttempt = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });

describe.each(SIDES)("a doubt about the %s, with both rounds before the trunk under way", (side) => {
  const other = otherSideOf(side);
  const purpose = PURPOSE_OF[side];

  it("is kept beside the ones before it, and the refusal counts only once every rerun was used", () => {
    const twice = toldBy(side, twoReruns, awaitingBothRounds(twoReruns), refusedByGate, refusedByGate);
    expect(twice.events).toMatchObject([{ type: "GatesAskedAgain", purpose }]);
    const { doubts, unheld } = readBothRounds(twice.after);
    expect(side === "checks" ? doubts : unheld.doubts).toEqual([REFUSAL, REFUSAL]);
    expect(side === "checks" ? unheld.doubts : doubts).toEqual([]);
    expect(toldBy(side, twoReruns, twice.after, refusedByGate).events[0]).toMatchObject({
      type: "GatesFailed",
      purpose,
    });
  });

  it("uses up its number for good, so a later doubt about the other has a number after it", () => {
    const doubted = toldBy(side, TEST_POLICY, awaitingBothRounds(), refusedByGate).after;
    const waiting = toldBy(side, TEST_POLICY, doubted, passed).after;
    const [askedAgain] = effectsOfTurn(toldBy(other, TEST_POLICY, waiting, refusedByGate));
    expect(askedAgain).toMatchObject({ purpose: PURPOSE_OF[other], ask: numberOf(side, doubted) + 1 });
  });

  it("stays with the stream that a refusal by the same side parks", () => {
    const doubted = toldBy(side, oneAttempt, awaitingBothRounds(oneAttempt), refusedByGate).after;
    const { after } = toldBy(side, oneAttempt, doubted, refusedAtOnceBy("types"));
    const ended = after.status === "analyzing" ? told(oneAttempt, after, noAnalysis).after : after;
    expect(ended).toMatchObject({ status: "parked", at: { doubts: [REFUSAL] } });
  });
});
