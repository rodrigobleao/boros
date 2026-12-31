import { type Effect, effectsAfter } from "../effects/effects.ts";
import { type CommitId, type Plan, PlanSchema } from "../plan/plan.ts";
import type { Change } from "../plan/risk.ts";
import { NO_USAGE } from "../plan/run.ts";
import type { Policy } from "../policy/policy.ts";
import { type StreamCommand, StreamCommandSchema } from "../state/commands.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { TEST_POLICY } from "./arbitraries.ts";
import { apply, askOf, CHANGES, commitNumber, DIAGNOSIS, FINDING, type Turn, usageAt } from "./walk.ts";

/**
 * What a stream is told in a test that goes step by step, as short words: each report below leaves
 * its ask at zero, and `told` fills in the ask the stream waits on.
 */

export const TWO_STEPS = PlanSchema.parse([
  { title: "Add the file", instructions: "Write it." },
  { title: "Use the file", instructions: "Call it." },
]);
export const ONE_STEP = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);

export const FORECAST_OF_TEST_POLICY = { costMicroUsd: 50_000_000, basis: "policy", streams: 0 };

/** The commit that every stream of these tests seals. */
export const SEALED = commitNumber(7);

const [, , MANIFEST] = CHANGES;

/**
 * Changes of a test that names them: what a walk may also report, without the walk to pick them. The
 * tiers and the judges are the ones of the default policy.
 */
export const NAMED_CHANGES = {
  /** Text that nobody runs: T0, and it touches none of its judges. */
  text: { paths: ["README.md"], lines: 4 },
  /** Code and the manifest of the project, which judges the change: T2. */
  manifest: { paths: ["src/model.ts", "package.json"], lines: 12 },
  /** A secret: T3, and it touches none of its judges. */
  secret: { paths: [".env.production"], lines: 1 },
  /** A test that loses lines, which judges the change: T2. */
  fewerTests: { paths: ["src/model.test.ts"], lines: 14, tookFrom: ["src/model.test.ts"] },
  /** The guide for agents, which judges the change: T2. */
  guide: { paths: ["AGENTS.md"], lines: 3 },
} satisfies Record<string, Change>;

export const cancel: StreamCommand = { type: "CancelStream" };
export const resume: StreamCommand = { type: "ResumeStream" };
export const resumeForNewVersion: StreamCommand = { type: "ResumeStream", newVersionRuns: true };
export const authorize: StreamCommand = { type: "AuthorizeStream" };

export const start: StreamCommand = { type: "StartWork" };
export const ran = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "succeeded", summary: "done" },
  usage: NO_USAGE,
};
export const gaveUp = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "failed", why: "it does not build" },
  usage: { ...NO_USAGE, turns: 1 },
};
export const outOfReach = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "out_of_reach", why: "only the commit message is left" },
  usage: { ...NO_USAGE, turns: 1 },
};
export const pastLimit = (commandsMsOf100?: number) => ({
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "past_limit", why: "the run passed its time limit of 60 minutes" },
  usage: {
    ...NO_USAGE,
    durationMs: 100,
    turns: 1,
    ...(commandsMsOf100 === undefined ? {} : { commandsMs: commandsMsOf100 }),
  },
});
export const passed = { type: "ReportGates", ask: 0, outcome: { kind: "passed" } };
/** The gates of this machine passed, and the checks at the remote are next. */
export const passedHere = { type: "ReportLocalGatesPassed", ask: 0 };
export const passedHereWithEntryGatesNext = { ...passedHere, entryGatesNext: true };
export const refusedByGate = {
  type: "ReportGates",
  ask: 0,
  outcome: { kind: "failed", gate: "tests", detail: "1 failed" },
};
export const refusedAtOnceBy = (gate: string) => ({
  type: "ReportGates",
  ask: 0,
  outcome: { kind: "failed", gate, detail: "1 failed", certain: true },
});
/** The gates refuse the work, and refuse it again when asked again: under the default policy, that counts. */
export const refusedForGood = [refusedByGate, refusedByGate];
export const sealed = { type: "ReportSeal", ask: 0, commit: SEALED };
export const sealedWithChecksNext = { ...sealed, checksNext: true };
export const approved = { type: "ReportReview", ask: 0, outcome: { kind: "approved" }, usage: usageAt(1) };
export const rejected = {
  type: "ReportReview",
  ask: 0,
  outcome: { kind: "rejected", findings: [FINDING] },
  usage: usageAt(1),
};
export const noVerdict = {
  type: "ReportReview",
  ask: 0,
  outcome: { kind: "failed", why: "nothing" },
  usage: usageAt(1),
};
export const changed = (change: Change | undefined = MANIFEST) => ({ type: "ReportChange", ask: 0, change });
/** The trunk took other work first, which changed the same lines. */
export const clashed = { type: "ReportIntegration", ask: 0, outcome: { kind: "conflict" } };
/** The trunk moved, and the stream was put on top of it as this commit. */
export const rebasedAs = (head: string) => ({
  type: "ReportIntegration",
  ask: 0,
  outcome: { kind: "rebased", head },
});
export const roundOwed = { type: "ReportIntegration", ask: 0, outcome: { kind: "round_owed" } };
export const gatesNext = { type: "ReportIntegration", ask: 0, outcome: { kind: "gates_next" } };

export const diagnosed = {
  type: "ReportDiagnosis",
  ask: 0,
  outcome: { kind: "diagnosed", ...DIAGNOSIS },
  usage: usageAt(1),
};
export const noDiagnosis = {
  type: "ReportDiagnosis",
  ask: 0,
  outcome: { kind: "failed", why: "nothing" },
  usage: usageAt(1),
};
/** A plan as its planner reports it: the first plan of a stream, or a new one of what is left. */
export const plannedAs = (plan: Plan, assumptions: string[] = []) => ({
  type: "ReportPlan",
  ask: 0,
  outcome: { kind: "planned", plan, assumptions },
  usage: usageAt(1),
});
export const saidGoOn = (forecastMicroUsd: number, costMicroUsd: number = usageAt(1).costMicroUsd) => ({
  type: "ReportAnalysis",
  ask: 0,
  outcome: { kind: "go_on", forecastMicroUsd, why: "Only the tests are left." },
  usage: { ...usageAt(1), costMicroUsd },
});
export const saidEnd = {
  type: "ReportAnalysis",
  ask: 0,
  outcome: { kind: "end", why: "What is left costs more than it is worth." },
  usage: usageAt(1),
};
export const saidReplan = {
  type: "ReportAnalysis",
  ask: 0,
  outcome: { kind: "replan", why: "Each step left builds what the first one built." },
  usage: usageAt(1),
};
export const saidGoOnAnew = {
  type: "ReportAnalysis",
  ask: 0,
  outcome: { kind: "go_on_anew", why: "Each round was refused on other lines." },
  usage: usageAt(1),
};
export const saidStop = {
  type: "ReportAnalysis",
  ask: 0,
  outcome: { kind: "stop", why: "The page needs a price that the shop does not keep." },
  usage: usageAt(1),
};
export const noAnalysis = {
  type: "ReportAnalysis",
  ask: 0,
  outcome: { kind: "failed", why: "nothing" },
  usage: usageAt(1),
};
export const noPlan = {
  type: "ReportPlan",
  ask: 0,
  outcome: { kind: "failed", why: "nothing" },
  usage: usageAt(1),
};

export type SessionReport =
  "ReportPlan" | "ReportRun" | "ReportDiagnosis" | "ReportAnalysis" | "ReportReview";
export const calledInvalid = (
  type: SessionReport,
  why = "messages: text content blocks must be non-empty",
) => ({
  type,
  ask: 0,
  outcome: { kind: "invalid_request", why },
  usage: usageAt(1),
});

/** The last word of work that was told to stop: it failed, and says what it consumed. */
const stoppedWork = { outcome: { kind: "failed", why: "The run was stopped." }, usage: usageAt(2) };
export const stoppedRun = { type: "ReportRun", ask: 0, ...stoppedWork, session: "stopped-session" };
export const stoppedReview = { type: "ReportReview", ask: 0, ...stoppedWork };
export const stoppedPlan = { type: "ReportPlan", ask: 0, ...stoppedWork };
export const stoppedDiagnosis = { type: "ReportDiagnosis", ask: 0, ...stoppedWork };
export const stoppedAnalysis = { type: "ReportAnalysis", ask: 0, ...stoppedWork };
const LAST_WORDS = {
  planning: stoppedPlan,
  running: stoppedRun,
  diagnosing: stoppedDiagnosis,
  replanning: stoppedPlan,
  analyzing: stoppedAnalysis,
  reviewing: stoppedReview,
};

/** A report as the stream would take it now: addressed to the ask it waits on. */
export function addressed(state: StreamState, command: object): StreamCommand {
  return StreamCommandSchema.parse("ask" in command ? { ...command, ask: askOf(state) } : command);
}

/** Tells a stream each thing in turn, and answers the last turn. */
export function told(limits: Policy, state: StreamState, ...commands: object[]): Turn {
  let turn: Turn = { before: state, command: cancel, policy: limits, events: [], after: state };
  for (const command of commands) turn = apply(turn.after, addressed(turn.after, command), limits);
  return turn;
}

/**
 * A stream that was stopped for good: told to stop and, when an agent was at work for it, given the
 * last word of that work.
 */
export function cancelled(limits: Policy, state: StreamState): StreamState {
  const stopped = apply(state, cancel, limits).after;
  if (stopped.status !== "stopping") return stopped;
  return told(limits, stopped, LAST_WORDS[stopped.at.status]).after;
}

/** A stream whose steps were written by whoever asked, waiting to start. */
export function planned(limits: Policy = TEST_POLICY, plan: Plan = TWO_STEPS): StreamState {
  return apply(ABSENT, { type: "PlanStream", intent: "a request", plan }, limits).after;
}

export function checkingWholeChange(limits: Policy = TEST_POLICY, plan: Plan = ONE_STEP): StreamState {
  const earlierSteps = plan.slice(1).flatMap(() => [start, ran, passed, sealed]);
  return told(limits, planned(limits, plan), ...earlierSteps, start, ran, passed, sealedWithChecksNext).after;
}

/** A stream of one step whose change waits for its review. */
export function reviewing(limits: Policy = TEST_POLICY, change: Change | undefined = MANIFEST): StreamState {
  return told(limits, planned(limits, ONE_STEP), start, ran, passed, sealed, changed(change)).after;
}

export function tellUpToEntryGates(limits: Policy = TEST_POLICY): StreamState {
  return told(limits, reviewing(limits), approved, gatesNext).after;
}

/**
 * A stream of one step whose change ended above what its request lets in, read first when its tier
 * asks for it, and that whoever answers for the work then let in.
 */
export function letIn(limits: Policy, change: Change): StreamState {
  const ended = reviewing(limits, change);
  const waiting = ended.status === "reviewing" ? told(limits, ended, approved).after : ended;
  return apply(waiting, authorize, limits).after;
}

/** The trunk moved under the change: it took the same lines first, or its gates refuse the change on top of it. */
export function movedUnder(limits: Policy, clash: boolean): object[] {
  if (clash) return [clashed];
  return [rebasedAs(commitNumber(8)), ...Array(limits.gates.rerunsOnFailure + 1).fill(refusedByGate)];
}

export function mergedBeforeTrunkWasRead(
  commit: CommitId = SEALED,
  limits: Policy = TEST_POLICY,
): StreamState {
  const entered = { type: "ReportIntegration", ask: 0, outcome: { kind: "merged", commit } };
  return told(limits, reviewing(limits), approved, entered).after;
}

/** What the decision of a turn asks of the outside world. */
export function effectsOfTurn(turn: Turn): Effect[] {
  return effectsAfter(turn.before, turn.events).effects;
}

/**
 * Whether an event lets the change of a stream into the trunk above what its request lets in: the
 * word of whoever answers for the work, or that word held for the repair of the change it let in.
 */
export function letsIn(event: { readonly type: string }): boolean {
  return event.type === "StreamAuthorized" || event.type === "AuthorizationHeld";
}
