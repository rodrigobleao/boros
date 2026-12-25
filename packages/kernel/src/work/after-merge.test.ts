import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy/policy.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { approved, effectsOfTurn, NAMED_CHANGES, reviewing, SEALED, told } from "../testing/telling.ts";
import { FINDING, type Turn, usageAt, walk } from "../testing/walk.ts";
import { isWaitingAfterMerge, type StreamState } from "./state.ts";

const LIMITS = PolicySchema.parse({
  routes: { implement: { runtime: "claude", model: "sonnet" }, review: { runtime: "claude", model: "opus" } },
  risk: { autonomy: "T3" },
  secondReading: { tiers: ["T3"] },
});

const merged = { type: "ReportIntegration", ask: 0, outcome: { kind: "merged", commit: SEALED } };
const read = (outcome: object) => ({ type: "ReportSecondReading", ask: 0, outcome, usage: usageAt(1) });
const noDefect = read({ kind: "no_defect_found" });
const defects = read({ kind: "defects_found", findings: [FINDING] });
const taken = { type: "ReportDefectsTaken", ask: 0, outcome: { kind: "nowhere" } };
const trunkSaid = (reading: number, outcome: object) => ({
  type: "ReportTrunk",
  commit: SEALED,
  reading,
  outcome,
});
const passed = trunkSaid(1, { kind: "passed" });
const refused = (reading: number) =>
  trunkSaid(reading, { kind: "refused", gate: "tests", detail: "1 failed" });

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const WALKS_THAT_REACH_BOTH_READINGS = 1_000;

const entering = () => told(LIMITS, reviewing(LIMITS, NAMED_CHANGES.secret), approved, merged);
const kindsAskedBy = (turn: Turn) => effectsOfTurn(turn).map(({ kind }) => kind);

function trunkOf(state: StreamState) {
  if (state.status !== "merged") throw new Error(`The stream is ${state.status}, not merged.`);
  return state.trunk;
}

function withoutTrunk(state: StreamState): object {
  return { ...state, trunk: undefined };
}

function turnsOfEachReading(turns: readonly Turn[]): [ofTrunk: Turn[], ofChange: Turn[]] {
  const counted = turns.filter(({ before, events }) => isWaitingAfterMerge(before) && events.length > 0);
  const isOfTrunk = ({ command }: Turn) => command.type === "ReportTrunk";
  return [counted.filter(isOfTrunk), counted.filter((turn) => !isOfTrunk(turn))];
}

describe("the second reading of a change that entered the trunk, whose trunk is read too", () => {
  it("is asked between the notice of the merge and the reading of the trunk", () => {
    expect(kindsAskedBy(entering())).toEqual(["Announce", "ReadMergedChange", "ReadTrunk"]);
  });

  it("is still waited for, under the same number and asked no second time, whatever is read of the trunk", () => {
    const waiting = entering().after;
    const again = told(LIMITS, waiting, refused(1));
    expect(kindsAskedBy(again)).toEqual(["ReadTrunk"]);
    const red = told(LIMITS, again.after, refused(2));
    expect(kindsAskedBy(red)).toEqual([]);
    expect(red.after).toMatchObject({ trunk: { kind: "read", verdict: "red" } });
    expect(withoutTrunk(red.after)).toStrictEqual(withoutTrunk(waiting));
    expect(told(LIMITS, red.after, noDefect).events).toHaveLength(1);
  });

  it("leaves what was read of the trunk as it was, and so does the report of its defects", () => {
    const green = { status: "merged", commit: SEALED, trunk: { kind: "read", verdict: "green" } };
    expect(told(LIMITS, entering().after, passed, noDefect).after).toStrictEqual(green);
    const reporting = told(LIMITS, entering().after, defects, passed).after;
    expect(reporting).toMatchObject({ ...green, defects: { findings: [FINDING] } });
    expect(told(LIMITS, reporting, taken).after).toStrictEqual(green);
  });

  it("never moves the reading of the trunk, nor the other way round, in whatever order they are told", async () => {
    const told = { ofTrunk: 0, ofChange: 0 };
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const [ofTrunk, ofChange] = turnsOfEachReading(walk(steps, limits, picks, true));
        for (const turn of ofTrunk) {
          expect(withoutTrunk(turn.after)).toStrictEqual(withoutTrunk(turn.before));
          expect(kindsAskedBy(turn).filter((kind) => kind !== "ReadTrunk")).toEqual([]);
        }
        for (const turn of ofChange) {
          expect(trunkOf(turn.after)).toStrictEqual(trunkOf(turn.before));
          expect(kindsAskedBy(turn)).not.toContain("ReadTrunk");
        }
        told.ofTrunk += ofTrunk.length;
        told.ofChange += ofChange.length;
      }),
      { numRuns: WALKS_THAT_REACH_BOTH_READINGS },
    );
    expect(told.ofTrunk).toBeGreaterThan(0);
    expect(told.ofChange).toBeGreaterThan(0);
  });
});
