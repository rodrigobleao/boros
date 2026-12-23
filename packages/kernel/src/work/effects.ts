import { z } from "zod";
import { InstantSchema } from "../shared/instant.ts";
import { diagnosisOf, foundBy, replanningOf } from "./effects-ladder.ts";
import type { StreamEvent } from "./events.ts";
import { evolve } from "./evolve.ts";
import {
  AskSchema,
  AttemptSchema,
  CommitIdSchema,
  type GatePurpose,
  GatePurposeSchema,
  InstructionsSchema,
  IntentSchema,
  PlanSchema,
  StepIndexSchema,
  TitleSchema,
} from "./plan.ts";
import { JudgesSchema, TierSchema } from "./risk.ts";
import {
  type Continuation,
  ContinuationSchema,
  DiagnosisSchema,
  FeedbackSchema,
  GateFailureSchema,
  RouteSchema,
} from "./run.ts";
import { isOver, type StreamState } from "./state.ts";

/** What every effect says first: which ask of the stream it is, for the report to name. */
const asked = { ask: AskSchema };

/** What an effect of the ladder says of the step that keeps failing, besides what it asks about it. */
const failed = {
  step: StepIndexSchema,
  route: RouteSchema,
  intent: IntentSchema,
  /** The failure that the step could not get past. */
  feedback: FeedbackSchema,
  /** Not to be carried out before this instant, when whoever is asked could not take the work. */
  notBefore: InstantSchema.optional(),
};

/**
 * A request for something outside the kernel. The kernel never runs an agent or touches git: it
 * says what is needed, as data, and whoever carries it out answers with a report.
 */
export const EffectSchema = z.discriminatedUnion("kind", [
  /** Asks for the steps that carry out an intent. */
  z.object({ kind: z.literal("PlanWork"), ...asked, intent: IntentSchema, route: RouteSchema }),
  z.object({
    kind: z.literal("ExecuteRun"),
    ...asked,
    step: StepIndexSchema,
    attempt: AttemptSchema,
    title: TitleSchema,
    instructions: InstructionsSchema,
    /** What the whole stream is for, and how many steps it has, so the step can be read in its place. */
    intent: IntentSchema,
    steps: z.number().int().min(1),
    route: RouteSchema,
    /**
     * Present when the step already had a run. This one goes on from its work, unless `clean` says
     * that the work was put aside and the step starts again.
     */
    continues: ContinuationSchema.optional(),
    /** Why the step kept failing, when that was asked and answered, for whoever tries it after that. */
    diagnosis: DiagnosisSchema.optional(),
  }),
  /**
   * Asks why a step keeps failing, of someone who reads the work as the last run left it and writes
   * nothing. `attempt` is the last attempt that was made at the step.
   */
  z.object({
    kind: z.literal("DiagnoseStep"),
    ...asked,
    ...failed,
    attempt: AttemptSchema,
    title: TitleSchema,
    instructions: InstructionsSchema,
    steps: z.number().int().min(1),
  }),
  /**
   * Asks for a new plan of what is left of a stream: steps to take the place of the one at `step`,
   * which nothing finished, and of every step after it. The steps before it are sealed and stay.
   */
  z.object({
    kind: z.literal("ReplanWork"),
    ...asked,
    ...failed,
    plan: PlanSchema,
    diagnosis: DiagnosisSchema.optional(),
  }),
  z.object({ kind: z.literal("RunGates"), ...asked, purpose: GatePurposeSchema }),
  z.object({
    kind: z.literal("SealStep"),
    ...asked,
    step: StepIndexSchema,
    attempt: AttemptSchema,
    title: TitleSchema,
  }),
  /** Asks what the stream changed, compared with the trunk. */
  z.object({ kind: z.literal("AssessChange"), ...asked, head: CommitIdSchema }),
  z.object({
    kind: z.literal("ReviewChange"),
    ...asked,
    head: CommitIdSchema,
    round: z.number().int().positive(),
    tier: TierSchema,
    route: RouteSchema,
    /** What the stream is for and what its steps were, so the review reads the change against them. */
    intent: IntentSchema,
    steps: z.array(TitleSchema),
    /** What of its own judges the change touches, which the reviewer is told to look at. */
    judges: JudgesSchema.optional(),
    /** A refusal of the gates that did not repeat when they were asked again, which the reviewer is told of. */
    flaked: GateFailureSchema.optional(),
    /** Not to be carried out before this instant, when the reviewer could not take the work. */
    notBefore: InstantSchema.optional(),
  }),
  z.object({ kind: z.literal("Integrate"), ...asked, head: CommitIdSchema }),
  /**
   * Says that the stream is over, to whoever wants to hear of it. It is the one effect that asks
   * nothing: no report answers it, and the stream waits for none.
   */
  z.object({ kind: z.literal("Announce"), ending: z.enum(["merged", "parked"]) }),
]);
export type Effect = z.infer<typeof EffectSchema>;

/** An effect that the stream waits to hear of: its report names the ask. */
export type AskedEffect = Extract<Effect, { readonly ask: number }>;

type Unnumbered<Kind> = Kind extends unknown ? Omit<Kind, "ask"> : never;

/** What is asked for, before it gets the number of the ask. */
export type Wanted = Unnumbered<AskedEffect>;

function continuationOf(state: Extract<StreamState, { status: "running" }>): Continuation | undefined {
  const { feedback, interrupted, session, startsClean } = state;
  // A contender is told no failure, and is still not the first to try the step: its folder was cleaned of work.
  if (!feedback && !interrupted && !startsClean) return undefined;
  return {
    interrupted,
    ...(feedback ? { feedback } : {}),
    ...(session === undefined ? {} : { session }),
    ...(startsClean ? { clean: true } : {}),
  };
}

function planningOf(after: StreamState): Wanted[] {
  if (after.status !== "planning") return [];
  return [{ kind: "PlanWork", intent: after.intent, route: after.route }];
}

function runOf(after: StreamState): Wanted[] {
  if (after.status !== "running") return [];
  const step = after.plan[after.step];
  if (!step) return [];
  const continues = continuationOf(after);
  return [
    {
      kind: "ExecuteRun",
      step: after.step,
      attempt: after.attempt,
      title: step.title,
      instructions: step.instructions,
      intent: after.intent,
      steps: after.plan.length,
      route: after.route,
      ...(continues ? { continues } : {}),
      ...foundBy(after),
    },
  ];
}

function afterGates(after: StreamState, purpose: GatePurpose): Wanted[] {
  if (purpose === "integration") {
    return after.status === "integrating" ? [{ kind: "Integrate", head: after.head }] : [];
  }
  if (after.status !== "sealing") return [];
  const step = after.plan[after.step];
  if (!step) return [];
  return [{ kind: "SealStep", step: after.step, attempt: after.attempt, title: step.title }];
}

/** A review that was put off waits for the instant its runtime gave. */
function review(after: StreamState): Wanted[] {
  if (after.status !== "reviewing") return [];
  const { head, tier, reviewer, intent, plan, reviewRound, hold, judges, flaked } = after;
  const steps = plan.map((step) => step.title);
  const wanted: Wanted = {
    kind: "ReviewChange",
    head,
    round: reviewRound,
    tier,
    route: reviewer,
    intent,
    steps,
    ...(judges ? { judges } : {}),
    ...(flaked ? { flaked } : {}),
    ...(hold ? { notBefore: hold.until } : {}),
  };
  return [wanted];
}

function integrate(after: StreamState): Wanted[] {
  return after.status === "integrating" ? [{ kind: "Integrate", head: after.head }] : [];
}

/**
 * What a stream waits for once it is taken up again where it stopped: the same thing as before,
 * asked for again. A stream that goes back to wait for a start asks for nothing here.
 */
function asBefore(after: StreamState): Wanted[] {
  switch (after.status) {
    case "verifying":
      return [{ kind: "RunGates", purpose: "step" }];
    case "diagnosing":
      return diagnosisOf(after);
    case "replanning":
      return replanningOf(after);
    case "sealing":
      return afterGates(after, "step");
    case "assessing":
      return [{ kind: "AssessChange", head: after.head }];
    case "reviewing":
      return review(after);
    case "integrating":
      return integrate(after);
    case "reverifying":
      return [{ kind: "RunGates", purpose: "integration" }];
    default:
      return [];
  }
}

function wantedAfter(after: StreamState, event: StreamEvent): Wanted[] {
  switch (event.type) {
    case "PlanningStarted":
      return planningOf(after);
    case "RunStarted":
      return runOf(after);
    case "RunSucceeded":
      return [{ kind: "RunGates", purpose: "step" }];
    case "GatesPassed":
      return afterGates(after, event.purpose);
    case "GatesAskedAgain":
      return [{ kind: "RunGates", purpose: event.purpose }];
    // A stream that climbs to a rung that only asks, or is told to wait there, asks as its status says.
    case "DiagnosisStarted":
    case "DiagnosisPostponed":
    case "ReplanningStarted":
    case "ReplanningPostponed":
      return asBefore(after);
    case "StepSealed":
      return after.status === "assessing" ? [{ kind: "AssessChange", head: after.head }] : [];
    case "ChangeAssessed":
      return [...review(after), ...integrate(after)];
    case "ReviewFailed":
    case "ReviewPostponed":
      return review(after);
    case "ReviewPassed":
      return integrate(after);
    case "StreamRebased":
      return [{ kind: "RunGates", purpose: "integration" }];
    case "StreamResumed":
    case "StreamAuthorized":
      return asBefore(after);
    default:
      return [];
  }
}

/**
 * What an event calls for, given the state it led to. Most events call for nothing.
 * The effects are stored together with the events, so none is lost and none is invented on replay.
 */
export function effectsOf(after: StreamState, event: StreamEvent): Effect[] {
  if (event.type === "StreamMerged" && after.status === "merged")
    return [{ kind: "Announce", ending: "merged" }];
  if (event.type === "StreamParked" && after.status === "parked")
    return [{ kind: "Announce", ending: "parked" }];
  if (!("ask" in after)) return [];
  const { ask } = after;
  return wantedAfter(after, event).map((wanted) => ({ ...wanted, ask }));
}

/**
 * What a decision calls for. A decision is one or more events that happen together, and only its
 * last event calls for anything, in the state the decision ends in: an event that is followed by
 * another was overtaken by it. A change assessed and parked at once is parked, and asks nothing.
 * The end of a stream is announced once: a parked stream that is cancelled was told already.
 */
export function effectsAfter(
  before: StreamState,
  events: readonly StreamEvent[],
): { readonly state: StreamState; readonly effects: Effect[] } {
  const state = events.reduce(evolve, before);
  const last = isOver(before) && isOver(state) ? undefined : events.at(-1);
  return { state, effects: last ? effectsOf(state, last) : [] };
}
