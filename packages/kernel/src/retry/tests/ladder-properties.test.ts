import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FIRST_ATTEMPT, type Plan } from "../../plan/plan.ts";
import type { StepFailure } from "../../plan/run.ts";
import { type Policy, PolicySchema } from "../../policy/policy.ts";
import { plannerOf } from "../../policy/routing.ts";
import type { StreamCommand } from "../../state/commands.ts";
import { type StreamEvent, StreamEventSchema } from "../../state/events.ts";
import { copyWhyJoiningWasRefused } from "../../state/evolution.ts";
import type { Progress } from "../../state/progress.ts";
import { isOver, type StreamState } from "../../state/state.ts";
import { choices, plan, policy, policyWithLadderSoonAtItsEnd, route } from "../../testing/arbitraries.ts";
import { isGivenEveryRungAnew } from "../../testing/rungs-anew.ts";
import { runsSeenIn, runtimeAndModelOf, turnsUntilAllSealed } from "../../testing/runs-seen.ts";
import { addressed, pastLimit, refusedAtOnceBy, saidStop } from "../../testing/telling.ts";
import { answers, apply, askOf, lastState, type Turn, walk } from "../../testing/walk.ts";
import { leaveOutEventsOfMends } from "../../testing/walk-mends.ts";
import { describeStepFailure } from "../ladder.ts";

/** The same policy with money to spare, for properties that are not about the budget. */
const generous = (limits: Policy) => PolicySchema.parse({ ...limits, budget: { streamUsd: 1_000 } });

/** How the rung of a contender is named below, before its place in the policy. */
const CONTENDER = "contender";
const GOES_ON = { clean: false, newSession: false } as const;

const SESSIONS_OF_LADDER = ["RunStarted", "DiagnosisStarted", "ReplanningStarted", "AnalystAskedAtLadderEnd"];
const SAME_WALKS_EVERY_TIME = { numRuns: 1_500, seed: 1 };
const RUNS_THAT_GO_ON_PAST_THE_LIMIT = 1;
const QUESTIONS_AT_THE_END_THAT_SAY_STOP = 1;

function mostSessionsWhenAnalystSaysStop(limits: Policy): number {
  const { diagnose, rescue, compete } = limits.routes;
  const eachRungOnce =
    limits.maxAttemptsPerStep +
    RUNS_THAT_GO_ON_PAST_THE_LIMIT +
    (diagnose ? 1 : 0) +
    (rescue ? 1 : 0) +
    compete.length;
  return (limits.replan.times + 1) * eachRungOnce + limits.replan.times + QUESTIONS_AT_THE_END_THAT_SAY_STOP;
}

/**
 * What a stream is told when nothing ever works: its runs give up or their work is refused, its
 * reviews find problems, the trunk took the same lines first and its gates refuse it on top of the
 * trunk. `luck` chooses among the ways to fail, and whether a diagnosis and a new plan come at all.
 * Nothing when the stream waits for nothing.
 */
function failing(state: StreamState, steps: Plan, luck: number): StreamCommand | undefined {
  const ask = askOf(state);
  const [first, second] = answers(state, 0, steps);
  if ("doubts" in state) return addressed(state, refusedAtOnceBy("tests"));
  switch (state.status) {
    case "running": {
      const pastTheLimit = [51, 50, undefined].map((commandsMs) => addressed(state, pastLimit(commandsMs)));
      return [first, second, ...pastTheLimit][luck % 5];
    }
    case "diagnosing":
    case "replanning":
      return luck % 2 === 0 ? first : second;
    case "analyzing":
      return state.question === "ladder_end" ? addressed(state, saidStop) : second;
    case "reviewing":
      return second;
    case "integrating":
      return luck % 2 === 0 ? { type: "ReportIntegration", ask, outcome: { kind: "conflict" } } : second;
    default:
      return first;
  }
}

/** More turns than any stream of these walks needs to end. A ladder that goes in circles stops here, and fails. */
const MOST_TURNS = 500;

function failingTurns(from: StreamState, steps: Plan, limits: Policy, lucks: readonly number[]): Turn[] {
  const turns: Turn[] = [];
  let state = from;
  while (!isOver(state) && turns.length < MOST_TURNS) {
    const command = failing(state, steps, lucks[turns.length] ?? 0);
    if (!command) break;
    const next = apply(state, command, limits);
    turns.push(next);
    state = next.after;
  }
  return turns;
}

function sessionsUntilOver(from: StreamState, steps: Plan, limits: Policy, lucks: readonly number[]) {
  const turns = failingTurns(from, steps, limits, lucks);
  const types = turns.flatMap(({ events }) => events.map(({ type }) => type));
  const sessions = types.filter((type) => SESSIONS_OF_LADDER.includes(type)).length;
  return { sessions, state: turns.at(-1)?.after ?? from };
}

/** The rungs that were taken, span by span: a span ends where the stream is given every rung anew. */
function rungsBySpan(turns: readonly Turn[]): string[][] {
  const spans: string[][] = [[]];
  for (const turn of turns) {
    for (const event of turn.events) {
      if (isGivenEveryRungAnew(turn, event)) spans.push([]);
      const rung = rungOf(event);
      if (rung !== undefined) spans.at(-1)?.push(rung);
    }
  }
  return spans;
}

/** How many new plans of what is left were asked for, each time the stream was taken up with every rung anew. */
function replansByTakingUp(turns: readonly Turn[]): number[] {
  const counts = [0];
  for (const turn of turns) {
    for (const event of turn.events) {
      if (event.type !== "StreamReplanned" && isGivenEveryRungAnew(turn, event)) counts.push(0);
      const isOfLadder = event.type === "ReplanningStarted" && event.feedback.kind !== "asked_by_analyst";
      if (isOfLadder) counts.push((counts.pop() ?? 0) + 1);
    }
  }
  return counts;
}

describe("the ladder, whatever state a stream is in", () => {
  it("ends within the sessions that the policy allows when nothing works from there on and its analyst says stop", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, choices, (steps, limits, picks, lucks) => {
        const reached = lastState(walk(steps, limits, picks, true));
        const { sessions, state } = sessionsUntilOver(reached, steps, limits, lucks);
        expect(isOver(state)).toBe(true);
        expect(sessions).toBeLessThanOrEqual(mostSessionsWhenAnalystSaysStop(limits));
      }),
    );
  });

  it("takes no rung twice for a step, and the contenders in their order, until the stream is given every rung anew", async () => {
    await fc.assert(
      fc.property(plan, policyWithLadderSoonAtItsEnd, choices, (steps, limits, picks) => {
        for (const span of rungsBySpan(walk(steps, limits, picks, true))) {
          expect(new Set(span).size).toBe(span.length);
          const contenders = span.filter((rung) => rung.startsWith(CONTENDER));
          expect(contenders).toEqual(contenders.map((_, at) => `${CONTENDER} ${at}`));
        }
      }),
      SAME_WALKS_EVERY_TIME,
    );
  });

  it("plans again what is left at most as many times as the policy says, until the stream is taken up with every rung anew", async () => {
    await fc.assert(
      fc.property(plan, policyWithLadderSoonAtItsEnd, choices, (steps, limits, picks) => {
        for (const count of replansByTakingUp(walk(steps, limits, picks, true))) {
          expect(count).toBeLessThanOrEqual(limits.replan.times);
        }
      }),
      SAME_WALKS_EVERY_TIME,
    );
  });

  it("carries no session of a committed change to a route of another model, and keeps it for a rescue of the same", async () => {
    const kept = new Set<boolean>();
    await fc.assert(
      fc.property(plan, policy, route, route, choices, (steps, limits, implement, rescue, lucks) => {
        const roomy = generous({ ...limits, routes: { ...limits.routes, implement, rescue } });
        const toCommit = turnsUntilAllSealed(steps, roomy);
        const runs = runsSeenIn([...toCommit, ...failingTurns(lastState(toCommit), steps, roomy, lucks)]);
        for (const run of runs.filter(({ picksUpSession }) => picksUpSession)) {
          expect(runtimeAndModelOf(run.route)).toBe(runtimeAndModelOf(run.sessionLeftBy));
        }
        const handed = runs.find(({ rescued }) => rescued);
        if (!handed) return;
        expect(handed.picksUpSession).toBe(runtimeAndModelOf(implement) === runtimeAndModelOf(rescue));
        kept.add(handed.picksUpSession);
      }),
    );
    expect(kept).toEqual(new Set([true, false]));
  });
});

/**
 * The rung that an event takes, named so that two of the same are told: the diagnosis of a step,
 * the rescue of the stream, or one contender. Nothing for an event that takes none, or that gives
 * the same hands another try.
 */
function rungOf(event: StreamEvent): string | undefined {
  if (event.type === "DiagnosisStarted") return `diagnose step ${event.step}`;
  if (event.type !== "StepRetryGranted") return undefined;
  if (event.rescue) return "rescue";
  return event.contender === undefined ? undefined : `${CONTENDER} ${event.contender}`;
}

/** The policy with none of the rungs that were added to the ladder: only the attempts and the rescue. */
function asBefore(limits: Policy): Policy {
  const { implement, plan: planner, review, rescue } = limits.routes;
  return PolicySchema.parse({
    ...limits,
    routes: { implement, plan: planner, review, rescue },
    replan: { times: 0 },
  });
}

function askedWhereParkedBefore(
  step: number,
  limits: Policy,
  feedback: StepFailure,
  reason: Attempts["reason"],
): StreamEvent {
  return reason === "attempts_exhausted"
    ? StreamEventSchema.parse({ type: "AnalystAskedAtLadderEnd", step, feedback, route: plannerOf(limits) })
    : { type: "StreamParked", reason, detail: describeStepFailure(feedback) };
}

/**
 * The rule that boros had before the ladder, kept here as it was written: another try while there
 * is one, then the rescue once, then the stream is parked. `tries` says whether the same hands try
 * again, and `attempt` which attempt the next run is.
 */
function before(
  progress: Progress,
  limits: Policy,
  feedback: StepFailure,
  tries: {
    readonly left: boolean;
    readonly attempt: number;
    readonly reason: "attempts_exhausted" | "review_not_converging" | "broken_after_rebase";
  },
): StreamEvent[] {
  const canBeRescued = limits.routes.rescue !== undefined && !progress.rescued;
  const { step } = progress;
  if (!tries.left && !canBeRescued) return [askedWhereParkedBefore(step, limits, feedback, tries.reason)];
  return [
    { type: "StepRetryGranted", step, attempt: tries.attempt, feedback, rescue: !tries.left, ...GOES_ON },
  ];
}

type Attempts = Parameters<typeof before>[3];

/**
 * What the rule of before would have decided after gates that refused for good: those of a step, or
 * those of a stream put on top of a trunk that moved, which follow the same rule with a reason of
 * their own. Nothing when the gates were asked again, or did not refuse.
 */
function gatesDecidedBefore(turn: Turn, limits: Policy, attempts: Attempts): StreamEvent[] | undefined {
  const { before: state, command, events } = turn;
  if (command.type !== "ReportGates" || command.outcome.kind !== "failed") return undefined;
  if (events[0]?.type !== "GatesFailed") return undefined;
  const { gate, detail } = command.outcome;
  if (state.status !== "verifying" && state.status !== "checking" && state.status !== "reverifying")
    return undefined;
  const kind = state.status === "verifying" ? "gate_failed" : "change_refused";
  if (events[0].purpose !== "integration") return before(state, limits, { kind, gate, detail }, attempts);
  const broken = { kind: "broken_after_rebase", gate, detail } as const;
  return before(state, limits, broken, { ...attempts, reason: "broken_after_rebase" });
}

/** What the rule of before would have decided after the failure that a turn reports. Nothing when the turn reports none. */
function decidedBefore(turn: Turn, limits: Policy): StreamEvent[] | undefined {
  const { before: state, command, events } = turn;
  const type = events[0]?.type ?? "RunWithoutTurn";
  if (!("attempt" in state) || type === "RunWithoutTurn" || type === "PlaceGiven") return undefined;
  const attempts = {
    left: state.attempt < limits.maxAttemptsPerStep,
    attempt: state.attempt + 1,
    reason: "attempts_exhausted",
  } as const;
  if (command.type === "ReportRun" && command.outcome.kind === "failed" && state.status === "running") {
    return before(state, limits, { kind: "run_failed", why: command.outcome.why }, attempts);
  }
  if (command.type === "ReportGates") return gatesDecidedBefore(turn, limits, attempts);
  if (command.type === "ReportIntegration" && command.outcome.kind === "conflict") {
    return before(state, limits, { ...command.outcome, ...copyWhyJoiningWasRefused(state) }, attempts);
  }
  if (
    command.type === "ReportReview" &&
    command.outcome.kind === "rejected" &&
    state.status === "reviewing"
  ) {
    const rounds = {
      left: state.reviewRound < limits.review.maxRounds,
      attempt: FIRST_ATTEMPT,
      reason: "review_not_converging",
    } as const;
    return before(state, limits, { kind: "review_rejected", findings: command.outcome.findings }, rounds);
  }
  return undefined;
}

describe("the ladder, under a policy that names nothing new and plans nothing again", () => {
  it("decides after every failure what boros decided before it had one, but for where the rescue starts, where the cause of a park lies and the question before a stream is parked for its attempts", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const old = asBefore(limits);
        for (const turn of walk(steps, old, picks, true)) {
          const expected = decidedBefore(turn, old);
          if (expected === undefined || turn.events.at(-1)?.type === "JoiningUndone") continue;
          const decided = turn.events.slice(-expected.length);
          const comparable = decided.map((event) => ({ ...event, causeLiesIn: undefined }));
          expect(
            comparable.map((event) => ("clean" in event && event.rescue ? { ...event, ...GOES_ON } : event)),
          ).toEqual(expected);
          expect(leaveOutEventsOfMends(turn.events).length - expected.length).toBeLessThanOrEqual(1);
        }
      }),
    );
  });

  it("starts the rescue clean for a step that was never sealed, and from the commit for a change that was", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const old = asBefore(limits);
        for (const turn of walk(steps, old, picks, true)) {
          for (const event of turn.events) {
            if (event.type !== "StepRetryGranted" || !("allSealed" in turn.before)) continue;
            expect(event.clean).toBe(event.rescue && !turn.before.allSealed);
          }
        }
      }),
    );
  });
});
