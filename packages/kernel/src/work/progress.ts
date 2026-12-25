import type { Instant } from "../shared/instant.ts";
import type { Assumptions, CommitId, Plan } from "./plan.ts";
import type { Judges, Tier } from "./risk.ts";
import type { Diagnosis, Feedback, GateFailure, Route, RuntimeName } from "./run.ts";
import type { Outside } from "./step-paths.ts";

/**
 * What came of asking why a step keeps failing: the diagnosis, or none, while whoever was asked has
 * not answered and when it failed or ended without one. Either way the step was asked about, and is
 * not asked about again.
 */
export type Diagnosed = ({ readonly kind: "found" } & Diagnosis) | { readonly kind: "missing" };

/** What the change of a stream was found to be when it was assessed: its tier, and what of its own judges it touches. */
export type Assessed = {
  readonly tier: Tier;
  readonly judges: Judges | undefined;
};

/** The commit that whoever answers for the work let into the trunk, and what it was when they did. */
export type LetIn = { readonly head: CommitId } & Assessed;

/** The number of the last thing the stream asked of the outside world. A report must name it to count. */
export type Asked = { readonly ask: number };

/**
 * A runtime that cannot take work before an instant, as told by the run it refused. With a model,
 * only the routes to that model of the runtime wait. Without one, every route of the runtime does.
 * A stream that waits for a route of a role that names another to use while it is held goes there.
 */
export type Hold = {
  readonly runtime: RuntimeName;
  readonly model?: string;
  readonly until: Instant;
  /** What the runtime said when it refused. */
  readonly why: string;
};

/**
 * The holds of runtimes that the stream learnt of and does not wait for now: of the route of a role
 * that it went on without, on the route that the role names to use while it is held, and of a route
 * it came back from. The scheduler is told of each until its instant passes, so that no work of
 * the stream asks a held route first. A stream that never went on without its route keeps none.
 */
export type Aside = { readonly otherHolds: readonly Hold[] };

/** Where a stream is in its plan, and what its runs left behind so far. */
export type Progress = {
  readonly intent: string;
  readonly plan: Plan;
  /**
   * What its planners took for granted where the intent did not say, the first plan's before those
   * of each new plan. Empty when nobody recorded any: its author wrote the steps, or its log is older.
   */
  readonly assumptions: Assumptions;
  readonly step: number;
  readonly attempt: number;
  /** What the runs of the stream cost so far, in millionths of a dollar. */
  readonly spentMicroUsd: number;
  /** The session that the last run of this step left, when the runtime keeps sessions. */
  readonly session: string | undefined;
  /** Why the last run of this step that finished was not enough. */
  readonly feedback: Feedback | undefined;
  /** Whether the last run of this step was cut short, so the next one goes on from its work. */
  readonly interrupted: boolean;
  /** Whether the stream was handed to the rescue route. It is handed once and stays there. */
  readonly rescued: boolean;
  /** How many reviews the change of the stream had so far. */
  readonly reviewRound: number;
  /** A refusal of the gates of this stream that did not repeat when they were asked again on the same work. */
  readonly flaked: GateFailure | undefined;
  /** What came of the diagnosis of this step. Nothing when none was asked since the step was planned. */
  readonly diagnosis: Diagnosed | undefined;
  /** The contender of the policy that the stream was handed to, counted from zero. Like the rescue, it keeps the stream. */
  readonly contender: number | undefined;
  /** Whether the work that `feedback` speaks of was put aside: the next run starts again from the last commit that passed. */
  readonly startsClean: boolean;
  /** How many times the stream got a new plan of what was left. */
  readonly replans: number;
  readonly runsWithoutTurnInARow: number;
  /**
   * Whether every step was sealed once. From then on a run repairs a change that is committed, for
   * a review that found problems, a trunk that took the same lines first or a trunk that moved under
   * it and broke it, and its step is not started again.
   */
  readonly allSealed: boolean;
  readonly outsideOfSteps: readonly (Outside | undefined)[];
  /** What the last assessment of the change found. Nothing before the change was first assessed. */
  readonly assessed: Assessed | undefined;
  /**
   * What whoever answers for the work let in, while the only thing that happened to the change since
   * is its repair for a trunk that took other work first. Nothing for any other stream, and for one
   * let in by a log that did not say what it let in.
   */
  readonly letIn: LetIn | undefined;
  readonly assessedChangeWasLetIn: boolean;
  readonly reviewedBy: readonly Route[];
} & Asked &
  Aside;

/** The progress of a stream, without what belongs to one status only. */
export function progressWithoutStatusFields(state: Progress): Progress {
  const { intent, plan, assumptions, step, attempt, spentMicroUsd, session, feedback, interrupted } = state;
  const { rescued, reviewRound, flaked, diagnosis, contender, startsClean, replans, allSealed } = state;
  const { runsWithoutTurnInARow, outsideOfSteps, ask, otherHolds } = state;
  const { assessed, letIn, assessedChangeWasLetIn, reviewedBy } = state;
  return {
    intent,
    plan,
    assumptions,
    step,
    attempt,
    spentMicroUsd,
    session,
    feedback,
    interrupted,
    rescued,
    reviewRound,
    flaked,
    diagnosis,
    contender,
    startsClean,
    replans,
    runsWithoutTurnInARow,
    allSealed,
    outsideOfSteps,
    assessed,
    letIn,
    assessedChangeWasLetIn,
    reviewedBy,
    ask,
    otherHolds,
  };
}
