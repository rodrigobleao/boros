import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { choices, plan, policy, route } from "../testing/arbitraries.ts";
import { runsSeenIn, runtimeAndModelOf, turnsUntilAllSealed } from "../testing/runs-seen.ts";
import { answers, apply, askOf, lastState, type Turn, walk } from "../testing/walk.ts";
import type { StreamCommand } from "./commands.ts";
import { parkedForBudget } from "./decision.ts";
import type { StreamEvent } from "./events.ts";
import { failureOf } from "./ladder.ts";
import { FIRST_ATTEMPT, type ParkReason, type Plan } from "./plan.ts";
import type { Progress } from "./progress.ts";
import type { Feedback } from "./run.ts";
import { isOver, type StreamState, stoppedFor } from "./state.ts";

/** The same policy with money to spare, for properties that are not about the budget. */
const generous = (limits: Policy) => PolicySchema.parse({ ...limits, budget: { streamUsd: 1_000 } });

/** How the rung of a contender is named below, before its place in the policy. */
const CONTENDER = "contender";
const GOES_ON = { clean: false, newSession: false } as const;

/** The sessions that the ladder gives a step: its runs, its diagnosis and a new plan of what is left. */
const SESSIONS: readonly StreamEvent["type"][] = ["RunStarted", "DiagnosisStarted", "ReplanningStarted"];

/**
 * The most sessions that a step which never passes can have: every rung that the policy names,
 * once, and all of them once more for each new plan.
 */
function mostSessions(limits: Policy): number {
  const { diagnose, rescue, compete } = limits.routes;
  const perPlan = limits.maxAttemptsPerStep + (diagnose ? 1 : 0) + (rescue ? 1 : 0) + compete.length;
  return (limits.replan.times + 1) * perPlan + limits.replan.times;
}

/** A refusal that counts at once, so that a round of gates is one turn. */
const REFUSAL = { kind: "failed", gate: "tests", detail: "1 failed", certain: true } as const;

/**
 * What a stream is told when nothing ever works: its runs give up or their work is refused, its
 * reviews find problems, the trunk took the same lines first and its gates refuse it on top of the
 * trunk. `luck` chooses among the ways to fail, and whether a diagnosis and a new plan come at all.
 * Nothing when the stream waits for nothing.
 */
function failing(state: StreamState, steps: Plan, luck: number): StreamCommand | undefined {
  const ask = askOf(state);
  const [first, second] = answers(state, 0, steps);
  switch (state.status) {
    case "running":
    case "diagnosing":
    case "replanning":
      return luck % 2 === 0 ? first : second;
    case "verifying":
    case "reverifying":
      return { type: "ReportGates", ask, outcome: REFUSAL };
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
  const sessions = turns.flatMap(({ events }) => events).filter(({ type }) => SESSIONS.includes(type)).length;
  return { sessions, state: turns.at(-1)?.after ?? from };
}

/**
 * The reasons a stream stops for having used up what the policy gives its work. Taken up again
 * after one of them, it has every rung anew. Stopped for any other reason, as by a word of its
 * owner in the middle of a run, it goes on with what it had left: the rungs it took stay taken, and
 * the next one is the one after them.
 */
const USED_UP: readonly ParkReason[] = [
  "attempts_exhausted",
  "out_of_reach",
  "budget_exhausted",
  "review_not_converging",
  "broken_after_rebase",
];

/**
 * Whether an event of a turn gives the stream every rung anew: a new plan, or being taken up after
 * it used them up. A stream that its owner cancelled once it was parked is taken up as it would
 * have been without the cancel.
 */
function givesAnew(turn: Turn, event: StreamEvent): boolean {
  if (event.type === "StreamReplanned") return true;
  const { before } = turn;
  return event.type === "StreamResumed" && before.status === "parked" && USED_UP.includes(stoppedFor(before));
}

/** The rungs that were taken, span by span: a span ends where the stream is given every rung anew. */
function rungsBySpan(turns: readonly Turn[]): string[][] {
  const spans: string[][] = [[]];
  for (const turn of turns) {
    for (const event of turn.events) {
      if (givesAnew(turn, event)) spans.push([]);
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
      if (event.type === "StreamResumed" && givesAnew(turn, event)) counts.push(0);
      if (event.type === "ReplanningStarted") counts.push((counts.pop() ?? 0) + 1);
    }
  }
  return counts;
}

describe("the ladder, whatever state a stream is in", () => {
  it("ends within the sessions that the policy allows when nothing works from there on", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, choices, (steps, limits, picks, lucks) => {
        const roomy = generous(limits);
        const reached = lastState(walk(steps, roomy, picks, true));
        const { sessions, state } = sessionsUntilOver(reached, steps, roomy, lucks);
        expect(isOver(state)).toBe(true);
        expect(sessions).toBeLessThanOrEqual(mostSessions(roomy));
      }),
    );
  });

  it("takes no rung twice for a step, and the contenders in their order, until the stream is given every rung anew", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const span of rungsBySpan(walk(steps, limits, picks, true))) {
          expect(new Set(span).size).toBe(span.length);
          const contenders = span.filter((rung) => rung.startsWith(CONTENDER));
          expect(contenders).toEqual(contenders.map((_, at) => `${CONTENDER} ${at}`));
        }
      }),
    );
  });

  it("plans again what is left at most as many times as the policy says, until the stream is taken up with every rung anew", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const count of replansByTakingUp(walk(steps, limits, picks, true))) {
          expect(count).toBeLessThanOrEqual(limits.replan.times);
        }
      }),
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

/**
 * The rule that boros had before the ladder, kept here as it was written: another try while there
 * is one, then the rescue once, then the stream is parked. `tries` says whether the same hands try
 * again, and `attempt` which attempt the next run is.
 */
function before(
  progress: Progress,
  spentMicroUsd: number,
  limits: Policy,
  feedback: Feedback,
  tries: {
    readonly left: boolean;
    readonly attempt: number;
    readonly reason: "attempts_exhausted" | "review_not_converging" | "broken_after_rebase";
  },
): StreamEvent[] {
  const canBeRescued = limits.routes.rescue !== undefined && !progress.rescued;
  if (!tries.left && !canBeRescued) {
    return [{ type: "StreamParked", reason: tries.reason, detail: failureOf(feedback) }];
  }
  const broke = parkedForBudget(spentMicroUsd, limits);
  if (broke.length > 0) return broke;
  const { step } = progress;
  return [
    { type: "StepRetryGranted", step, attempt: tries.attempt, feedback, rescue: !tries.left, ...GOES_ON },
  ];
}

type Attempts = Parameters<typeof before>[4];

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
  if (state.status === "verifying") {
    return before(state, state.spentMicroUsd, limits, { kind: "gate_failed", gate, detail }, attempts);
  }
  if (state.status !== "reverifying") return undefined;
  const broken = { kind: "broken_after_rebase", gate, detail } as const;
  return before(state, state.spentMicroUsd, limits, broken, { ...attempts, reason: "broken_after_rebase" });
}

/** What the rule of before would have decided after the failure that a turn reports. Nothing when the turn reports none. */
function decidedBefore(turn: Turn, limits: Policy): StreamEvent[] | undefined {
  const { before: state, command, events } = turn;
  if (!("attempt" in state) || events.length === 0 || events[0]?.type === "RunWithoutTurn") return undefined;
  const attempts = {
    left: state.attempt < limits.maxAttemptsPerStep,
    attempt: state.attempt + 1,
    reason: "attempts_exhausted",
  } as const;
  if (command.type === "ReportRun" && command.outcome.kind === "failed" && state.status === "running") {
    const spent = state.spentMicroUsd + command.usage.costMicroUsd;
    return before(state, spent, limits, { kind: "run_failed", why: command.outcome.why }, attempts);
  }
  if (command.type === "ReportGates") return gatesDecidedBefore(turn, limits, attempts);
  if (command.type === "ReportIntegration" && command.outcome.kind === "conflict") {
    return before(state, state.spentMicroUsd, limits, command.outcome, attempts);
  }
  if (
    command.type === "ReportReview" &&
    command.outcome.kind === "rejected" &&
    state.status === "reviewing"
  ) {
    const spent = state.spentMicroUsd + command.usage.costMicroUsd;
    const { findings } = command.outcome;
    const rounds = {
      left: state.reviewRound < limits.review.maxRounds,
      attempt: FIRST_ATTEMPT,
      reason: "review_not_converging",
    } as const;
    return before(state, spent, limits, { kind: "review_rejected", findings }, rounds);
  }
  return undefined;
}

describe("the ladder, under a policy that names nothing new and plans nothing again", () => {
  it("decides after every failure what boros decided before it had one, but for where the rescue starts and where the cause of a park lies", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const old = asBefore(limits);
        for (const turn of walk(steps, old, picks, true)) {
          const expected = decidedBefore(turn, old);
          if (expected === undefined) continue;
          const decided = turn.events.slice(-expected.length);
          const comparable = decided.map((event) => ({ ...event, causeLiesIn: undefined }));
          expect(
            comparable.map((event) => ("clean" in event && event.rescue ? { ...event, ...GOES_ON } : event)),
          ).toEqual(expected);
          expect(turn.events.length - expected.length).toBeLessThanOrEqual(1);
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
