import { describe, expect, it } from "vitest";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  addressed,
  approved,
  cancel,
  effectsOfTurn,
  passed,
  planned,
  ran,
  reviewing,
  SEALED,
  start,
  told,
} from "../testing/telling.ts";
import { apply } from "../testing/walk.ts";
import { decide } from "./decide.ts";
import { ABSENT } from "./state.ts";

describe("a stream that is cancelled", () => {
  it("stops where it is, says who wanted it so, and asks for nothing more", () => {
    const running = told(TEST_POLICY, planned(), start).after;
    const turn = apply(running, { type: "CancelStream", why: "The feature was dropped." }, TEST_POLICY);
    expect(turn.events).toEqual([
      { type: "StreamParked", reason: "cancelled", detail: "The feature was dropped." },
    ]);
    expect(turn.after).toMatchObject({ status: "parked", reason: "cancelled", at: running });
    expect(effectsOfTurn(turn)).toEqual([{ kind: "Announce", ending: "parked" }]);
  });

  it("no longer takes the report of what it was waiting for", () => {
    const running = told(TEST_POLICY, planned(), start).after;
    const parked = apply(running, cancel, TEST_POLICY).after;
    const late = addressed(running, ran);
    expect(decide(parked, late, TEST_POLICY)).toMatchObject({
      ok: false,
      refusal: { reason: "stale_report" },
    });
  });

  it("can be stopped at any moment before the trunk, also before it started", () => {
    const before = [
      planned(),
      told(TEST_POLICY, planned(), start, ran).after,
      told(TEST_POLICY, planned(), start, ran, passed).after,
      reviewing(),
    ];
    expect(before.map((state) => state.status)).toEqual(["ready", "verifying", "sealing", "reviewing"]);
    for (const state of before) {
      expect(apply(state, cancel, TEST_POLICY).after).toMatchObject({ status: "parked", at: state });
    }
  });

  it("is not stopped while it enters the trunk: by then it is too late to say no", () => {
    const integrating = told(TEST_POLICY, reviewing(), approved).after;
    expect(integrating.status).toBe("integrating");
    expect(decide(integrating, cancel, TEST_POLICY)).toEqual({
      ok: false,
      refusal: { reason: "too_late", status: "integrating" },
    });
  });

  it("is not stopped twice, and a stream that is over or was never asked for is not stopped at all", () => {
    const parked = apply(planned(), cancel, TEST_POLICY).after;
    const merged = told(TEST_POLICY, reviewing(), approved, {
      type: "ReportIntegration",
      ask: 0,
      outcome: { kind: "merged", commit: SEALED },
    }).after;
    expect(merged.status).toBe("merged");
    for (const state of [parked, merged, ABSENT]) {
      expect(decide(state, cancel, TEST_POLICY)).toMatchObject({
        ok: false,
        refusal: { reason: "unexpected_command" },
      });
    }
  });
});
