import type { Policy } from "../policy/policy.ts";
import { InstantSchema } from "../shared/instant.ts";
import type { StreamCommand } from "../work/commands.ts";
import { decide } from "../work/decide.ts";
import type { StreamEvent } from "../work/events.ts";
import { evolve } from "../work/evolve.ts";
import { CommitIdSchema, type Plan } from "../work/plan.ts";
import { NO_USAGE, type RunUsage } from "../work/run.ts";
import { ABSENT, type StreamState } from "../work/state.ts";

/**
 * A walk drives a stream with commands chosen from a list of numbers, so a property test can explore
 * the state machine deeply: at each turn the number picks one of the commands that make sense for
 * the current state, or one that does not.
 */

export type Turn = {
  readonly before: StreamState;
  readonly command: StreamCommand;
  readonly events: readonly StreamEvent[];
  readonly after: StreamState;
};

export function commitNumber(n: number) {
  return CommitIdSchema.parse(n.toString(16).padStart(40, "0"));
}

/** What a run of the walk consumed: between nothing and a few dollars, decided by the turn. */
export function usageAt(turn: number): RunUsage {
  return { ...NO_USAGE, inputTokens: turn, outputTokens: 1, costMicroUsd: (turn % 4) * 1_500_000, turns: 1 };
}

/** Each turn of a walk is one second, so a postponement of a few turns ends inside the walk. */
export function instantAt(turn: number) {
  return InstantSchema.parse(turn * 1_000);
}

const failedGate = { kind: "failed", gate: "tests", detail: "1 test failed" } as const;

/** The reports that whatever the stream is waiting for could send back. */
export function answers(state: StreamState, turn: number): StreamCommand[] {
  switch (state.status) {
    case "ready":
      return [{ type: "StartStep" }];
    case "running": {
      const ran = {
        type: "ReportRun",
        step: state.step,
        attempt: state.attempt,
        usage: usageAt(turn),
      } as const;
      const until = instantAt(turn + 3);
      return [
        { ...ran, outcome: { kind: "succeeded", summary: "done" }, session: `session-${turn}` },
        { ...ran, outcome: { kind: "failed", why: "the agent gave up" } },
        { ...ran, outcome: { kind: "postponed", until, why: "out of quota" }, session: `session-${turn}` },
      ];
    }
    case "verifying":
      return [
        { type: "ReportGates", purpose: "step", outcome: { kind: "passed" } },
        { type: "ReportGates", purpose: "step", outcome: failedGate },
      ];
    case "sealing":
      return [{ type: "ReportSeal", step: state.step, commit: commitNumber(turn) }];
    case "integrating":
      return [
        { type: "ReportIntegration", outcome: { kind: "merged", commit: state.head } },
        { type: "ReportIntegration", outcome: { kind: "rebased", head: commitNumber(turn) } },
        { type: "ReportIntegration", outcome: { kind: "conflict" } },
      ];
    case "reverifying":
      return [
        { type: "ReportGates", purpose: "integration", outcome: { kind: "passed" } },
        { type: "ReportGates", purpose: "integration", outcome: failedGate },
      ];
    default:
      return [];
  }
}

/** Commands that may arrive at any moment, whether the stream waits for them or not. */
function noise(plan: Plan, turn: number): StreamCommand[] {
  return [
    { type: "PlanStream", intent: "the same request again", plan },
    { type: "StartStep" },
    { type: "ReportEffectFailure", why: "the adapter failed" },
    { type: "ReportSeal", step: 99, commit: commitNumber(turn) },
    {
      type: "ReportRun",
      step: 0,
      attempt: 99,
      outcome: { kind: "succeeded", summary: "late" },
      usage: usageAt(turn),
    },
  ];
}

export function apply(state: StreamState, command: StreamCommand, policy: Policy): Turn {
  const decision = decide(state, command, policy);
  const events = decision.ok ? decision.value : [];
  return { before: state, command, events, after: events.reduce(evolve, state) };
}

function pick<T>(options: readonly T[], choice: number): T | undefined {
  return options[choice % options.length];
}

/** Plans the stream, then lets each number choose the next command. */
export function walk(plan: Plan, policy: Policy, choices: readonly number[], withNoise: boolean): Turn[] {
  const planned = apply(ABSENT, { type: "PlanStream", intent: "a request", plan }, policy);
  const turns = [planned];
  let state = planned.after;
  choices.forEach((choice, turn) => {
    const options = [...answers(state, turn), ...(withNoise ? noise(plan, turn) : [])];
    const command = pick(options, choice);
    if (!command) return;
    const next = apply(state, command, policy);
    turns.push(next);
    state = next.after;
  });
  return turns;
}

export function lastState(turns: readonly Turn[]): StreamState {
  return turns.at(-1)?.after ?? ABSENT;
}
