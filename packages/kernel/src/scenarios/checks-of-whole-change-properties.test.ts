import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Plan } from "../plan/plan.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import type { StreamCommand } from "../state/commands.ts";
import type { StreamEvent } from "../state/events.ts";
import { isOwedRoundAwaited } from "../state/evolution.ts";
import { isOver, isUnfinished, type StreamState, wantsPlace } from "../state/state.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { addressed, effectsOfTurn, saidStop } from "../testing/telling.ts";
import { answers, apply, askOf, instantAt, lastState, type Turn, walk } from "../testing/walk.ts";
import { leaveOutEventsOfMends } from "../testing/walk-mends.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const ENOUGH_WALKS_TO_REFUSE_A_CHANGE = { numRuns: 300 };

const MOST_TURNS_UNTIL_OVER = 600;

const REFUSED_FOR_CERTAIN = { kind: "failed", gate: "tests", detail: "1 failed", certain: true } as const;

type LastSeal = "said nothing" | "checks owed" | "checks passed";

function whatLastSealLeaves(left: LastSeal, event: StreamEvent): LastSeal {
  if (event.type === "StepSealed") return "said nothing";
  if (event.type === "ChecksAwaited" && event.purpose === "change") return "checks owed";
  return event.type === "GatesPassed" && event.purpose === "change" ? "checks passed" : left;
}

function saysChecksAreNext(command: StreamCommand): boolean {
  return command.type === "ReportSeal" && command.checksNext === true;
}

function isAfterShortMend(state: StreamState): boolean {
  return state.status === "sealing" && state.owedRound === "put_off_at_next_seal";
}

function sealSayingNothingOfChecks(command: StreamCommand): StreamCommand {
  if (command.type !== "ReportSeal") return command;
  const { checksNext: _checksNext, ...without } = command;
  return without;
}

function sealsOfLastStep(turns: readonly Turn[]): Turn[] {
  return turns.filter(
    ({ before, command, events }) =>
      command.type === "ReportSeal" &&
      before.status === "sealing" &&
      before.step === before.plan.length - 1 &&
      events.length > 0,
  );
}

function answerWhenOnlyTheRemoteRefuses(state: StreamState, turn: number, steps: Plan) {
  if (state.status === "checking") {
    return { type: "ReportGates", ask: askOf(state), outcome: REFUSED_FOR_CERTAIN } as const;
  }
  if (state.status === "analyzing" && state.question === "ladder_end") return addressed(state, saidStop);
  const [forward] = answers(state, turn, steps);
  return forward?.type === "ReportSeal" ? { ...forward, checksNext: true as const } : forward;
}

function leaveForecastToPolicy(state: StreamState): StreamState {
  if (state.status === "analyzing" || !("forecast" in state)) return state;
  return { ...state, forecast: undefined };
}

function turnsWhenOnlyTheRemoteRefuses(from: StreamState, steps: Plan, limits: Policy): Turn[] {
  const turns: Turn[] = [];
  let state = leaveForecastToPolicy(from);
  while (!isOver(state) && turns.length < MOST_TURNS_UNTIL_OVER) {
    const command = answerWhenOnlyTheRemoteRefuses(state, turns.length, steps);
    if (command === undefined) break;
    const turn = apply(state, command, limits);
    turns.push(turn);
    state = leaveForecastToPolicy(turn.after);
  }
  return turns;
}

describe("the checks of a whole change, whatever else happens to its stream", () => {
  it("passed before the change is assessed, in every stream whose last seal said that they are next", async () => {
    const seen = new Set<LastSeal>();
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const turns = walk(steps, limits, picks, true);
        let left: LastSeal = "said nothing";
        for (const event of turns.flatMap(({ events }) => events)) {
          if (event.type === "ChangeAssessed") seen.add(left);
          left = whatLastSealLeaves(left, event);
        }
      }),
      ENOUGH_WALKS_TO_REFUSE_A_CHANGE,
    );
    expect(seen).toEqual(new Set(["said nothing", "checks passed"]));
  });

  it("are asked for by every last seal that says so, but for the one after a short mend, and by no other seal", async () => {
    const asked = new Set<boolean>();
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const turns = walk(steps, limits, picks, true);
        for (const turn of sealsOfLastStep(turns)) {
          const isAsked = saysChecksAreNext(turn.command) && !isAfterShortMend(turn.before);
          asked.add(isAsked);
          expect(turn.after.status).toBe(isAsked ? "checking" : "assessing");
          expect(effectsOfTurn(turn).map(({ kind }) => kind)).toEqual([
            isAsked ? "AwaitChecks" : "AssessChange",
          ]);
        }
        const last = new Set(sealsOfLastStep(turns));
        for (const turn of turns.filter((each) => !last.has(each))) {
          const twin = apply(turn.before, sealSayingNothingOfChecks(turn.command), turn.policy);
          expect(twin.events).toEqual(turn.events);
          expect(twin.after).toEqual(turn.after);
        }
      }),
    );
    expect(asked).toEqual(new Set([true, false]));
  });

  it("leave a stream that waits for them unfinished and without a place, and a cancel parks it at once", async () => {
    let waited = 0;
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        walk(steps, limits, picks, true).forEach(({ after }, turn) => {
          if (after.status !== "checking") return;
          waited += 1;
          expect(isUnfinished(after)).toBe(true);
          expect(wantsPlace(after, instantAt(turn))).toBe(false);
          const cancelled = apply(after, { type: "CancelStream" }, limits).after;
          expect(cancelled).toMatchObject({ status: "parked", reason: "cancelled" });
          const taken = apply(cancelled, { type: "ResumeStream" }, limits);
          const kept = { ...after, letIn: undefined, partOfBoros: undefined, wasRequestCalledInvalid: false };
          expect(taken.after).toEqual({ ...kept, ask: after.ask + 1 });
          const owed = isOwedRoundAwaited(after) ? { roundOwed: true } : {};
          expect(effectsOfTurn(taken)).toEqual([
            { kind: "AwaitChecks", purpose: "change", ...owed, ask: after.ask + 1 },
          ]);
        });
      }),
    );
    expect(waited).toBeGreaterThan(0);
  });

  it("end a stream whose change they always refuse, though all else goes well, once its analyst says stop, and throw no commit away", async () => {
    let refused = 0;
    await fc.assert(
      fc.property(plan, policy, choices, (steps, any, picks) => {
        const limits = PolicySchema.parse({ ...any, budget: { streamUsd: 1_000 } });
        const reached = lastState(walk(steps, limits, picks, true));
        const turns = turnsWhenOnlyTheRemoteRefuses(reached, steps, limits);
        expect(isOver(lastState(turns)) || turns.length === 0).toBe(true);
        const refusals = turns.filter(({ before }) => before.status === "checking");
        const triesAndRescue = limits.maxAttemptsPerStep + (limits.routes.rescue ? 1 : 0);
        expect(refusals.length).toBeLessThanOrEqual(triesAndRescue);
        refused += refusals.length;
        for (const { events: everyEvent } of refusals) {
          const events = leaveOutEventsOfMends(everyEvent);
          expect(events[0]).toMatchObject({ type: "GatesFailed", purpose: "change" });
          expect(["StepRetryGranted", "AnalystAskedAtLadderEnd"]).toContain(events[1]?.type);
          if (events[1]?.type !== "StepRetryGranted") continue;
          expect(events[1]).toMatchObject({ clean: false, feedback: { kind: "change_refused" } });
          expect(events[1].contender).toBeUndefined();
        }
        const last = refusals.at(-1);
        if (last !== undefined) {
          expect(last.after).toMatchObject({ question: "ladder_end", failure: { kind: "change_refused" } });
          const over = lastState(turns);
          expect(over).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
          expect(over).toMatchObject({ at: { status: "checking", feedback: { kind: "change_refused" } } });
        }
      }),
      ENOUGH_WALKS_TO_REFUSE_A_CHANGE,
    );
    expect(refused).toBeGreaterThan(0);
  });
});
