import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { CommitId } from "../plan/plan.ts";
import type { Feedback, GateTime } from "../plan/run.ts";
import type { UnnoticedChanges } from "../plan/unnoticed.ts";
import type { Policy } from "../policy/policy.ts";
import { describeStepFailure, takeNextRung } from "../retry/ladder.ts";
import { StreamEventSchema } from "../state/events.ts";
import { findStandingCause } from "../state/refused-round.ts";
import type { StreamState } from "../state/state.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { answers, apply, lastState, type Turn, walk } from "../testing/walk.ts";
import { leaveOutEventsOfMends } from "../testing/walk-mends.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

/** More turns than a stream needs to reach the trunk again and again until its ladder is used up. */
const MOST_TURNS = 400;

/** Where each answer of a walk sends a stream on its way to the trunk: it is rebased there, and its gates refuse it. */
const REBASED_AT = 1;
const REFUSED_AT = 1;

/**
 * Goes on from where a walk left a stream, each time with the answer that takes it towards the trunk,
 * except that the trunk always moved, and that the gates refuse what was put on top of it.
 */
function towardsABrokenTrunk(from: StreamState, limits: Policy): Turn[] {
  const turns: Turn[] = [];
  let state = from;
  for (let turn = 0; turn < MOST_TURNS; turn += 1) {
    const options = answers(state, turn);
    const at = state.status === "integrating" ? REBASED_AT : state.status === "reverifying" ? REFUSED_AT : 0;
    const command = options[at];
    if (!command) break;
    const next = apply(state, command, limits);
    turns.push(next);
    state = next.after;
  }
  return turns;
}

type Reverifying = Extract<StreamState, { status: "reverifying" }>;

/** A turn in which the gates of a rebased stream refused it for good, with what the stream was and what it is told. */
type Broken = {
  readonly turn: Turn;
  readonly state: Reverifying;
  readonly feedback: Extract<Feedback, { kind: "broken_after_rebase" }>;
  readonly trunkUnder: CommitId | undefined;
  readonly unnoticedChanges: UnnoticedChanges | undefined;
  readonly times: readonly GateTime[] | undefined;
};

/** The turns of a walk in which the gates refused a stream put on top of the trunk, and the refusal counted. */
function brokenIn(turns: readonly Turn[]): Broken[] {
  return turns.flatMap((turn) => {
    const { before: state, command, events } = turn;
    if (state.status !== "reverifying" || command.type !== "ReportGates") return [];
    if (command.ask !== state.ask) return [];
    if (command.outcome.kind !== "failed" || events[0]?.type !== "GatesFailed") return [];
    if (command.ask !== state.ask) return [];
    const { gate, detail, ...told } = command.outcome;
    if (findStandingCause(state.outsideTries, { gate, refusedBy: state.awaits }) !== undefined) return [];
    const { trunkUnder, unnoticedChanges, times } = told;
    const feedback = { kind: "broken_after_rebase", gate, detail } as const;
    return [{ turn, state, feedback, trunkUnder, unnoticedChanges, times }];
  });
}

/** Whether a committed change has a rung left: a try of the same hands, or the rescue that it never had. */
function hasRung(state: Reverifying, limits: Policy): boolean {
  const rescue = limits.routes.rescue !== undefined && !state.rescued && state.contender === undefined;
  return state.attempt < limits.maxAttemptsPerStep || rescue;
}

/**
 * Runs a property over every final refusal of the gates on top of the trunk in the walks, and fails
 * when no walk had one: a property that is never asked proves nothing.
 */
async function eachBroken(check: (broken: Broken, limits: Policy) => void): Promise<void> {
  let seen = 0;
  await fc.assert(
    fc.property(plan, policy, choices, (steps, limits, picks) => {
      const walked = walk(steps, limits, picks, true);
      const turns = [...walked, ...towardsABrokenTrunk(lastState(walked), limits)];
      for (const broken of brokenIn(turns)) {
        seen += 1;
        check(broken, limits);
      }
    }),
  );
  expect(seen).toBeGreaterThan(0);
}

describe("a stream that its gates refuse once it was put on top of a trunk that moved", () => {
  it("is not parked while it has a try or an untaken rescue, whatever it spent", async () => {
    await eachBroken(({ turn, state }, limits) => {
      if (!hasRung(state, limits)) return;
      expect(turn.events.some((event) => event.type === "StreamParked")).toBe(false);
      expect(turn.after.status).toBe("ready");
    });
  });

  it("climbs the ladder as a committed change, told that the trunk moved under the work", async () => {
    await eachBroken(({ turn, state, feedback, trunkUnder, unnoticedChanges, times }, limits) => {
      const { gate, detail } = feedback;
      expect(leaveOutEventsOfMends(turn.events)).toEqual([
        { type: "GatesFailed", purpose: "integration", gate, detail, trunkUnder, unnoticedChanges, times },
        ...takeNextRung(state, limits, feedback),
      ]);
    });
  });

  it("is written to the log as it was decided, and read back from it with which gate refused and what it printed", async () => {
    await eachBroken(({ turn, feedback }) => {
      for (const event of turn.events) expect(StreamEventSchema.parse(event)).toStrictEqual(event);
      const granted = turn.events.find((event) => event.type === "StepRetryGranted");
      if (granted?.type === "StepRetryGranted") expect(granted.feedback).toStrictEqual(feedback);
    });
  });

  it("gets no diagnosis, no contender and no new plan: the rungs that start a step again are not for it", async () => {
    await eachBroken(({ turn }) => {
      for (const event of turn.events) {
        expect(["DiagnosisStarted", "ReplanningStarted"]).not.toContain(event.type);
        if (event.type === "StepRetryGranted") {
          expect(event.contender).toBeUndefined();
          expect(event.clean).toBe(false);
        }
      }
    });
  });

  it("is parked as broken after a rebase, with what its gate did, when no rung is left", async () => {
    await eachBroken(({ turn, state, feedback }, limits) => {
      if (hasRung(state, limits)) return;
      expect(leaveOutEventsOfMends(turn.events)[1]).toEqual({
        type: "StreamParked",
        reason: "broken_after_rebase",
        detail: describeStepFailure(feedback),
      });
      expect(turn.after).toMatchObject({ status: "parked", at: { status: "reverifying", feedback } });
    });
  });

  it("is repaired when it is taken up again after that, and its gates are not asked about the same commit", async () => {
    await eachBroken(({ turn, feedback }, limits) => {
      if (turn.after.status !== "parked" || turn.after.reason !== "broken_after_rebase") return;
      const taken = apply(turn.after, { type: "ResumeStream" }, limits);
      expect(taken.events).toEqual([{ type: "StreamResumed", repair: true }]);
      expect(StreamEventSchema.parse(taken.events[0])).toStrictEqual(taken.events[0]);
      expect(taken.after).toMatchObject({ status: "ready", feedback, rescued: false, reviewRound: 0 });
      expect(taken.after).not.toHaveProperty("head");
    });
  });
});
