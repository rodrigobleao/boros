import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decide } from "../../decide/decide.ts";
import { effectsAfter } from "../../effects/effects.ts";
import { evolve } from "../../evolve/evolve.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import { StreamCommandSchema } from "../../state/commands.ts";
import { StreamEventSchema } from "../../state/events.ts";
import type { StreamState, StreamStatus } from "../../state/state.ts";
import { plan, policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import { parkedFor, QUEUED, READY, UNREADABLE } from "../../testing/named-streams.ts";
import { cancelled, effectsOfTurn, resume, told } from "../../testing/telling.ts";
import { apply, walk } from "../../testing/walk.ts";
import { ParkReasonSchema } from "../plan.ts";

const WALK_COUNT = 1_000;
const SAME_WALKS_EVERY_TIME = { numRuns: WALK_COUNT, seed: 1 };

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const replaced = StreamIdSchema.parse("orders-page");
const replacement = StreamIdSchema.parse("orders-page-again");
const replace = { type: "ReplaceAfter", replaced, replacement } as const;
const nameReplaced = { type: "AfterReplaced", replaced, replacement } as const;

const ANSWER_WHILE: Record<Exclude<StreamStatus, "parked">, "taken" | "refused"> = {
  absent: "refused",
  queued: "taken",
  planning: "refused",
  ready: "taken",
  running: "refused",
  verifying: "refused",
  diagnosing: "refused",
  replanning: "refused",
  analyzing: "refused",
  sealing: "refused",
  checking: "refused",
  assessing: "refused",
  reviewing: "refused",
  integrating: "refused",
  reverifying: "refused",
  proving: "refused",
  stopping: "refused",
  merged: "refused",
  divided: "refused",
  inconsistent: "refused",
};

const stateOfEachStatus = new Map<string, StreamState>([[UNREADABLE.status, UNREADABLE]]);
for (const [steps, limits, picks] of await fc.sample(
  fc.tuple(plan, policy, choices),
  SAME_WALKS_EVERY_TIME,
)) {
  for (const { before, after } of walk(steps, limits, picks, true)) {
    for (const state of [before, after]) stateOfEachStatus.set(state.status, state);
  }
}

function expectRefusedAndUnreadable(state: StreamState): void {
  expect(decide(state, replace, TEST_POLICY)).toEqual({
    ok: false,
    refusal: { reason: "unexpected_command", status: state.status },
  });
  expect(evolve(state, nameReplaced)).toMatchObject({
    status: "inconsistent",
    event: "AfterReplaced",
    previous: state.status,
  });
}

function expectTakenWithNothingChanged(state: StreamState): void {
  const turn = apply(state, replace, TEST_POLICY);
  expect(turn.events).toStrictEqual([nameReplaced]);
  expect(turn.after).toStrictEqual(state);
  expect(effectsOfTurn(turn)).toEqual([]);
}

describe("a stream told that one of the names it comes after is another now", () => {
  it.each(Object.entries(ANSWER_WHILE))("is, while it is %s: %s", (status, answer) => {
    const state = stateOfEachStatus.get(status);
    if (state === undefined) throw new Error(`No walk reached a stream that is ${status}.`);
    if (answer === "taken") expectTakenWithNothingChanged(state);
    else expectRefusedAndUnreadable(state);
  });

  it.each(ParkReasonSchema.options)("is refused while it is parked for %s, but for after_ended", (reason) => {
    const parked = parkedFor(reason);
    if (reason === "after_ended") expectTakenWithNothingChanged(parked);
    else expectRefusedAndUnreadable(parked);
  });

  it("is refused once its owner cancelled it on top of that park", () => {
    const given = cancelled(TEST_POLICY, parkedFor("after_ended"));
    expect(given).toMatchObject({ reason: "cancelled", cancelledFrom: "after_ended" });
    expectRefusedAndUnreadable(given);
  });

  it.each([QUEUED, READY])(
    "goes back to wait as it did while $status, once it is taken up again",
    (state) => {
      const ended = { type: "AfterEnded", cameAfter: replaced, how: "cancelled" };
      expect(told(TEST_POLICY, state, ended, replace, resume).after).toStrictEqual(state);
    },
  );

  it("says so in one event that changes nothing of its state and asks for nothing, or refuses, at every moment", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { before, after } of walk(steps, limits, picks, true)) {
          for (const state of [before, after]) {
            const decision = decide(state, replace, limits);
            const waits =
              state.status === "queued" ||
              state.status === "ready" ||
              (state.status === "parked" && state.reason === "after_ended");
            expect(decision.ok).toBe(waits);
            if (!decision.ok) continue;
            expect(decision.value).toStrictEqual([nameReplaced]);
            const called = effectsAfter(state, decision.value);
            expect(called.effects).toEqual([]);
            expect(called.state).toEqual(state);
          }
        }
      }),
    );
  });
});

describe("what is written of a name that was replaced by another", () => {
  it.each([
    { written: "the event", schema: StreamEventSchema, whole: nameReplaced },
    { written: "the command", schema: StreamCommandSchema, whole: replace },
  ])("is in $written the name it was and the name it is now, each the name of a stream", (each) => {
    const { schema, whole } = each;
    expect(schema.parse(whole)).toStrictEqual(whole);
    for (const wrong of [
      { replaced: undefined },
      { replacement: undefined },
      { replaced: "orders page" },
      { replacement: "" },
    ]) {
      expect(schema.safeParse({ ...whole, ...wrong }).success).toBe(false);
    }
  });
});
