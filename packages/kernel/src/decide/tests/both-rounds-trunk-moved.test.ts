import { describe, expect, it } from "vitest";
import { PolicySchema } from "../../policy/policy.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  awaitingBothRounds,
  awaitingOnly,
  HEAD_OF_BOTH_ROUNDS as HEAD,
  numberOf,
  reportsOfEitherSideTakenUnder,
  SIDES,
  toldBy,
  withoutNumbers,
} from "../../testing/both-rounds.ts";
import {
  clashed,
  effectsOfTurn,
  passed,
  refusedByGate,
  resume,
  saidStop,
  start,
  told,
} from "../../testing/telling.ts";
import { askOf, commitNumber } from "../../testing/walk.ts";

const trying = (times: number) => PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: times });
const both = awaitingBothRounds();

describe("a trunk that moved while the checks and the unheld gates were under way", () => {
  const onto = commitNumber(10);
  const rebased = {
    type: "ReportIntegration",
    ask: 0,
    outcome: { kind: "rebased", head: commitNumber(9), onto },
  };

  it("ends both rounds, and the stream is judged anew at its new head with no attempt spent", () => {
    const doubted = toldBy("checks", TEST_POLICY, both, refusedByGate).after;
    const turn = toldBy("unheld gates", TEST_POLICY, doubted, rebased);
    expect(turn.events).toStrictEqual([{ type: "StreamRebased", head: commitNumber(9), onto }]);
    const ask = numberOf("checks", doubted) + 1;
    expect(turn.after).toMatchObject({ status: "reverifying", awaits: "gates", doubts: [], attempt: 1, ask });
    expect(turn.after).toMatchObject({ head: commitNumber(9) });
    expect(turn.after).not.toHaveProperty("unheld");
    expect(effectsOfTurn(turn)).toStrictEqual([{ kind: "RunGates", purpose: "integration", ask }]);
    for (const side of SIDES) {
      expect(reportsOfEitherSideTakenUnder(numberOf(side, doubted), turn.after)).toEqual([]);
    }
  });

  it("is told under the number of either round, also once the other passed, and never under one that passed", () => {
    const proving = toldBy("checks", TEST_POLICY, both, passed).after;
    const checksLeft = toldBy("unheld gates", TEST_POLICY, both, passed).after;
    const putElsewhere = [
      ...SIDES.map((side) => toldBy(side, TEST_POLICY, both, rebased)),
      told(TEST_POLICY, proving, rebased),
      toldBy("checks", TEST_POLICY, checksLeft, rebased),
    ];
    for (const { events, after } of putElsewhere) {
      expect(events).toStrictEqual([{ type: "StreamRebased", head: commitNumber(9), onto }]);
      expect(after).toMatchObject({ status: "reverifying", awaits: "gates", attempt: 1 });
      expect(after).not.toHaveProperty("unheld");
    }
    for (const command of [rebased, clashed]) {
      expect(toldBy("unheld gates", TEST_POLICY, checksLeft, command).events).toEqual([]);
    }
  });

  it("gives a stream that clashes what a clash gets, with nothing left of either round", () => {
    for (const side of SIDES) {
      const turn = toldBy(side, TEST_POLICY, both, clashed);
      const alone = told(TEST_POLICY, awaitingOnly(side), clashed);
      expect(turn.events).toStrictEqual(alone.events);
      expect(withoutNumbers(turn.after)).toStrictEqual(withoutNumbers(alone.after));
      expect(turn.after).toMatchObject({ status: "ready", attempt: 2, feedback: { kind: "conflict" } });
    }
  });

  it("asks the analyst about a clash that ends the tries, and has it repaired once it is taken up again", () => {
    const limits = trying(1);
    const waiting = awaitingBothRounds(limits);
    const proving = toldBy("checks", limits, waiting, passed).after;
    for (const [state, status] of [
      [waiting, "integrating"],
      [proving, "proving"],
    ] as const) {
      const asked = toldBy("unheld gates", limits, state, clashed);
      expect(asked.events).toMatchObject([{ type: "AnalystAskedAtLadderEnd" }]);
      expect(askOf(asked.after)).toBe(numberOf("unheld gates", waiting) + 1);
      const parked = told(limits, asked.after, saidStop).after;
      expect(parked).toMatchObject({ status: "parked", at: { status, head: HEAD } });
      const goneOn = told(limits, parked, resume, start);
      expect(goneOn.before).toMatchObject({ status: "ready", feedback: { kind: "conflict" } });
      expect(askOf(goneOn.after)).toBe(askOf(asked.after) + 1);
    }
  });
});
