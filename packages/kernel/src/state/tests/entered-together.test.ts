import { describe, expect, it } from "vitest";
import { decide } from "../../decide/decide.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { approved, effectsOfTurn, reviewing, told } from "../../testing/telling.ts";
import { commitNumber } from "../../testing/walk.ts";
import { StreamCommandSchema } from "../commands.ts";
import { StreamEventSchema } from "../events.ts";

const OWN = commitNumber(20);
const TRUNK = commitNumber(21);
const OTHERS = ["price-list", "orders-page"];
const integrating = told(TEST_POLICY, reviewing(), approved).after;

const enterAs = (entered: object) =>
  told(TEST_POLICY, integrating, {
    type: "ReportIntegration",
    ask: 0,
    outcome: { kind: "merged", commit: OWN, ...entered },
  });
const readTrunkAs = (commit: string, reading: number, outcome: object) => ({
  type: "ReportTrunk",
  commit,
  reading,
  outcome,
});
const PASSED = { kind: "passed" };
const REFUSED = { kind: "refused", gate: "tests", detail: "1 failed" };

describe("a stream that entered the trunk with others", () => {
  it("says with which ones, in the order given, and to which commit the trunk moved", () => {
    const { events } = enterAs({ enteredWith: OTHERS, trunkMovedTo: TRUNK });
    expect(events).toStrictEqual([
      { type: "StreamMerged", commit: OWN, enteredWith: OTHERS, trunkMovedTo: TRUNK },
    ]);
    expect(events.map((event) => StreamEventSchema.parse(event))).toStrictEqual(events);
  });

  it("says no commit of the trunk when that is its own, as for the last of them", () => {
    for (const entered of [{ enteredWith: OTHERS }, { enteredWith: OTHERS, trunkMovedTo: OWN }]) {
      const turn = enterAs(entered);
      expect(turn.events).toStrictEqual([{ type: "StreamMerged", commit: OWN, enteredWith: OTHERS }]);
      expect(effectsOfTurn(turn)).toContainEqual({ kind: "ReadTrunk", commit: OWN, reading: 1 });
    }
  });

  it("has the trunk read at the commit that it moved to, at the second reading too", () => {
    const entered = enterAs({ enteredWith: OTHERS, trunkMovedTo: TRUNK });
    expect(entered.after).toMatchObject({ status: "merged", commit: OWN });
    expect(effectsOfTurn(entered)).toStrictEqual([
      { kind: "Announce", ending: "merged" },
      { kind: "ReadTrunk", commit: TRUNK, reading: 1 },
    ]);
    const again = told(TEST_POLICY, entered.after, readTrunkAs(TRUNK, 1, REFUSED));
    expect(again.events).toStrictEqual([{ type: "TrunkAskedAgain", gate: "tests", detail: "1 failed" }]);
    expect(effectsOfTurn(again)).toStrictEqual([{ kind: "ReadTrunk", commit: TRUNK, reading: 2 }]);
    const read = told(TEST_POLICY, again.after, readTrunkAs(TRUNK, 2, PASSED));
    expect(read.events).toStrictEqual([{ type: "TrunkPassed" }]);
  });

  it("takes nothing that is said of its own commit when the trunk moved past it", () => {
    const { after } = enterAs({ enteredWith: OTHERS, trunkMovedTo: TRUNK });
    for (const outcome of [PASSED, REFUSED]) {
      const report = StreamCommandSchema.parse(readTrunkAs(OWN, 1, outcome));
      expect(decide(after, report, TEST_POLICY)).toStrictEqual({ ok: true, value: [] });
    }
  });
});

describe("a stream that entered the trunk alone", () => {
  it("leaves the event it always left, to the byte, and has the trunk read at its own commit", () => {
    const turn = enterAs({});
    expect(turn.events).toStrictEqual([{ type: "StreamMerged", commit: OWN }]);
    expect(JSON.stringify(turn.events)).toBe(`[{"type":"StreamMerged","commit":"${OWN}"}]`);
    expect(turn.after).toStrictEqual({
      status: "merged",
      commit: OWN,
      trunk: { kind: "asked", reading: 1 },
    });
    expect(effectsOfTurn(turn)).toContainEqual({ kind: "ReadTrunk", commit: OWN, reading: 1 });
  });
});
