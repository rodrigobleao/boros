import { z } from "zod";
import type { PartOfBoros } from "../plan/part-of-boros.ts";
import type { Assumptions, AttemptSchema, CommitId, Plan, StepIndexSchema } from "../plan/plan.ts";
import type { Judges, Tier } from "../plan/risk.ts";
import type { Diagnosis, GateFailure, Route, RuntimeName, StepFailure } from "../plan/run.ts";
import type { OpenMend } from "../plan/short-mend.ts";
import type { Outside } from "../plan/step-paths.ts";
import { type Forecast, forecastOfPolicy } from "../policy/forecast.ts";
import type { Policy } from "../policy/policy.ts";
import type { Instant } from "../shared/instant.ts";
import { hasAnythingMoved, type Moved, type Movement } from "./movement.ts";
import type { OutsideTries, RefusedRound } from "./refused-round.ts";
import type { AtWork, StreamStatus } from "./state.ts";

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

export type Asked = { readonly ask: number; readonly lastAsk?: number };

export function lastNumberGiven({ ask, lastAsk }: Asked): number {
  return lastAsk ?? ask;
}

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

export type OwedRound = "none" | "put_off_at_next_seal" | "owed";

export type OrderToGoOn = "none" | "stands" | "carried_out";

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
  readonly forecast: Forecast | undefined;
  readonly orderToGoOn: OrderToGoOn;
  readonly movement: Movement;
  /** The session that the last run of this step left, when the runtime keeps sessions. */
  readonly session: string | undefined;
  /** Why the last run of this step that finished was not enough. */
  readonly feedback: StepFailure | undefined;
  /** Whether the last run of this step was cut short, so the next one goes on from its work. */
  readonly interrupted: boolean;
  readonly faultOutside: string | undefined;
  readonly partOfBoros: PartOfBoros | undefined;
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
  readonly replans: number;
  readonly runsWithoutTurnInARow: number;
  readonly wasRequestCalledInvalid: boolean;
  readonly passedTimeLimit: boolean;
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
  readonly refusedRound: RefusedRound | undefined;
  readonly openMend: OpenMend | undefined;
  readonly owedRound: OwedRound;
  readonly outsideTries: OutsideTries;
} & Asked &
  Aside;

type RouteOfCutRun = { readonly route: Route; readonly standsInFor?: Route };

export type GavePlace = { readonly goesOnBy: RouteOfCutRun | undefined };

export type MayHaveGivenPlace = { readonly gavePlace?: GavePlace };

export type RunUnderWay = {
  readonly route: Route;
  readonly standsInFor: Route | undefined;
  readonly waitBeforeStart: { readonly hold: Hold | undefined } & Aside & MayHaveGivenPlace;
  readonly isToldToGivePlace: boolean;
};

export type SessionLeft = { readonly sessionLeft: string | undefined };

export type ReadingUnderWay = {
  readonly standsInFor: Route | undefined;
  readonly givingPlace: "no" | "told" | "given";
} & SessionLeft;

export const NOT_GIVING_PLACE = { givingPlace: "no" } as const;

export const WITH_NO_SESSION_BEFORE = { ...NOT_GIVING_PLACE, sessionLeft: undefined } as const;

export function forecastThatHoldsNextRun(
  { spentMicroUsd, forecast: ownForecast, orderToGoOn, gavePlace }: Progress & MayHaveGivenPlace,
  policy: Policy,
): Forecast | undefined {
  if (orderToGoOn === "stands" || gavePlace !== undefined) return undefined;
  const forecast = ownForecast ?? forecastOfPolicy(policy);
  return spentMicroUsd > forecast.costMicroUsd ? forecast : undefined;
}

type GroundsToGoOn = { readonly moved: Moved; readonly afterOrderedRun?: true | undefined };

export function groundsToGoOnPastForecast({ movement, orderToGoOn }: Progress): GroundsToGoOn {
  const { moved } = movement;
  return orderToGoOn === "carried_out" ? { moved, afterOrderedRun: true } : { moved };
}

export function canGoOnPastForecast({ moved, afterOrderedRun }: GroundsToGoOn): boolean {
  return afterOrderedRun === true || hasAnythingMoved(moved);
}

/** The progress of a stream, without what belongs to one status only. */
export function progressWithoutStatusFields(state: Progress): Progress {
  const { intent, plan, assumptions, step, attempt, spentMicroUsd, session, feedback, interrupted } = state;
  const { rescued, reviewRound, flaked, diagnosis, contender, startsClean, replans, allSealed } = state;
  const { runsWithoutTurnInARow, outsideOfSteps, assessed, letIn, otherHolds, faultOutside, forecast } =
    state;
  const { orderToGoOn, movement, passedTimeLimit, partOfBoros, wasRequestCalledInvalid } = state;
  const { refusedRound, openMend, owedRound, outsideTries } = state;
  return {
    intent,
    plan,
    assumptions,
    step,
    attempt,
    spentMicroUsd,
    forecast,
    orderToGoOn,
    movement,
    session,
    feedback,
    interrupted,
    faultOutside,
    partOfBoros,
    rescued,
    reviewRound,
    flaked,
    diagnosis,
    contender,
    startsClean,
    replans,
    runsWithoutTurnInARow,
    wasRequestCalledInvalid,
    passedTimeLimit,
    allSealed,
    outsideOfSteps,
    assessed,
    letIn,
    refusedRound,
    openMend,
    owedRound,
    outsideTries,
    ask: lastNumberGiven(state),
    otherHolds,
  };
}

export function isRoundOwed({ owedRound }: Pick<Progress, "owedRound">): boolean {
  return owedRound !== "none";
}

export const WorkOfRequestSchema = z.enum([
  "planning",
  "run",
  "diagnosis",
  "replanning",
  "analysis",
  "review",
]);
type WorkOfRequest = z.infer<typeof WorkOfRequestSchema>;

const WORK_OF_STATUS = {
  planning: "planning",
  running: "run",
  diagnosing: "diagnosis",
  replanning: "replanning",
  analyzing: "analysis",
  reviewing: "review",
} as const satisfies Readonly<Record<AtWork["status"], WorkOfRequest>>;

type WhereWorkStands = {
  readonly step?: z.infer<typeof StepIndexSchema>;
  readonly attempt?: z.infer<typeof AttemptSchema>;
};

export function isStatusOfWorkOfAgent(status: StreamStatus): boolean {
  return status in WORK_OF_STATUS;
}

export function nameWorkOfStatus<Status extends AtWork["status"]>(
  status: Status,
): (typeof WORK_OF_STATUS)[Status] {
  return WORK_OF_STATUS[status];
}

export function readStepOfWork(state: AtWork): WhereWorkStands {
  return state.status === "planning" ? {} : { step: state.step, attempt: state.attempt };
}
