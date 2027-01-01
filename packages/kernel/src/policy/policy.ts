import { z } from "zod";
import { MAX_STEPS } from "../plan/plan.ts";
import { RiskSchema, TierSchema } from "../plan/risk.ts";
import { RouteSchema } from "../plan/run.ts";
import { ForgeReadsSchema } from "./forge-reads.ts";
import { HealthSchema } from "./health.ts";
import { ShortMendLinesSchema } from "./short-mend.ts";
import { UpdateTrialSchema } from "./update-trial.ts";
import { BackupSchema, DiskSchema, WorkspacesSchema } from "./upkeep.ts";

const MIN_ATTEMPTS_PER_STEP = 1;

/**
 * Two rounds of repair capture most of the gain there is to get. After that, something has to
 * change, which is the job of the resolution ladder and not of one more attempt.
 */
const DEFAULT_ATTEMPTS_PER_STEP = 2;

/** Above this a step is not being repaired, it is being rewritten by trial. */
const MAX_ATTEMPTS_PER_STEP = 5;

const MIN_RUNS_WITHOUT_TURN = 1;
const DEFAULT_RUNS_WITHOUT_TURN = 3;
const MAX_RUNS_WITHOUT_TURN = 10;

const MIN_STEPS_PER_STREAM = 1;

const MIN_DESIGN_NOTE_CHARS = 1_000;
const DEFAULT_DESIGN_NOTE_CHARS = 30_000;
// why: one brief may join several notes, and a brief has a limit of its own that a longer note would use up; held by "refuses a longest design note one character outside its range, or not whole"
const MAX_DESIGN_NOTE_CHARS = 50_000;

const MIN_CONCURRENT_STREAMS = 1;
const DEFAULT_CONCURRENT_STREAMS = 2;

/** One control process on one node. More than this waits for remote runners. */
const MAX_CONCURRENT_STREAMS = 16;

/** Less than this does not pay for the first read of a small repository. */
const MIN_BUDGET_USD = 0.05;
const MAX_BUDGET_USD = 1_000;

/**
 * A net, not a brake: a long step given to the most costly model stays under half of this. A run
 * that passes it is lost, not working.
 */
const DEFAULT_RUN_BUDGET_USD = 10;

const DEFAULT_STREAM_BUDGET_USD = 50;

const MIN_RUN_MINUTES = 1;

/** A step that fits one run is small. Twice the median of a card of version 0.4 is already too long. */
const DEFAULT_RUN_MINUTES = 30;
const MAX_RUN_MINUTES = 240;

const MIN_REVISITS = 0;

/** Twice more tells a bad moment of something outside from something that will not work. */
const DEFAULT_REVISITS = 2;

/** Past this a stream is not waiting for a bad moment to pass. It is asking for someone. */
const MAX_REVISITS = 5;

const MIN_REVISIT_MINUTES = 1;

/** A network, a registry or a service that failed is usually back within minutes. */
const DEFAULT_REVISIT_MINUTES = 10;

/** A day. Longer than this is a stream that nobody is going to remember. */
const MAX_REVISIT_MINUTES = 1_440;

const MIN_QUOTA_RETRY_MINUTES = 1;

/** How long to wait before asking again a runtime that refused work and did not say until when. */
const DEFAULT_QUOTA_RETRY_MINUTES = 10;
const MAX_QUOTA_RETRY_MINUTES = 240;

/** A minute, the shortest pause after any refusal: a shorter hold would ask a refusing runtime in a loop. */
const MIN_LONGEST_HOLD_MINUTES = 1;

/** An hour of idling at most before a runtime on hold is asked again, in case its limit was lifted early. */
const DEFAULT_LONGEST_HOLD_MINUTES = 60;

/** A day, the longest wait before a stopped stream is taken up again: no hold outlasts that either. */
const MAX_LONGEST_HOLD_MINUTES = 1_440;

/** Nothing between two tries, for a scenario that runs on the real clock of the machine. */
const MIN_EFFECT_FIRST_PAUSE_SECONDS = 0;

/** A network or a forge that failed once is often back within a minute, and a try costs nothing to wait for. */
const DEFAULT_EFFECT_FIRST_PAUSE_SECONDS = 60;

/** Longer than the longest pause allowed, the first pause could not grow at all. */
const MAX_EFFECT_FIRST_PAUSE_SECONDS = 3_600;

/** A pause shorter than a second is no pause: the try would come before anything outside could change. */
const MIN_EFFECT_MAX_PAUSE_SECONDS = 1;

/** A quarter of an hour. An outage longer than that is for the revisits of the stream, which wait longer. */
const DEFAULT_EFFECT_MAX_PAUSE_SECONDS = 900;

/** An hour. Past this a stream waits on a try longer than its owner would wait to be told. */
const MAX_EFFECT_MAX_PAUSE_SECONDS = 3_600;

const MIN_REVIEW_ROUNDS = 1;

/**
 * Two rounds of review catch what a second look catches. In version 0.4 a stream that went past
 * them took 3.8 more on average, so past two rounds something else has to change.
 */
const DEFAULT_REVIEW_ROUNDS = 2;
const MAX_REVIEW_ROUNDS = 4;

const MIN_GATE_RERUNS = 0;

/**
 * One more round tells a check that fails now and then from work that is wrong. The first time boros
 * gated a change to itself, a check the change had not touched failed once in three rounds, and the
 * stream paid for it with two sessions and its rescue.
 */
const DEFAULT_GATE_RERUNS = 1;

/** Work that fails this many rounds in a row is wrong, or its checks say nothing. */
const MAX_GATE_RERUNS = 3;

/** A step that three other models could not finish either is not short of hands. */
const MAX_CONTENDERS = 3;

const MIN_REPLANS = 0;

/** One new plan tells a step that was cut wrong from work that will not be done this way. */
const DEFAULT_REPLANS = 1;

/** A second new plan would be a third reading of the same request, and that is for whoever asked. */
const MAX_REPLANS = 1;

/** Zero turns off the watch of the passes of a boros that serves. */
const MIN_PASS_MINUTES = 0;

/**
 * An hour. A pass waits only for transactions of the store, for a reading of the free space of the
 * disk and, when idle, for local git calls of two minutes at most each: runs, gates and remote checks
 * are jobs that it does not wait for.
 */
const DEFAULT_PASS_MINUTES = 60;

/** A day. A pass that a day did not end is stuck, and so is the boros that waits that long to say so. */
const MAX_PASS_MINUTES = 1_440;

/** A whole number of minutes inside its range, and the one it is when left out. */
const wholeMinutesInRange = (min: number, max: number, fallback: number) =>
  z.number().int().min(min).max(max).default(fallback);

const GatesSchema = z
  .strictObject({
    /** How many times gates that refuse the work are asked again, on the same work, before that counts. */
    rerunsOnFailure: z.number().int().min(MIN_GATE_RERUNS).max(MAX_GATE_RERUNS).default(DEFAULT_GATE_RERUNS),
    shortMendLines: ShortMendLinesSchema,
  })
  .readonly();

const ReviewSchema = z
  .strictObject({
    /** A change of this tier or above is read by another model before it enters the trunk. */
    fromTier: TierSchema.default("T2"),
    /** How many times a review may send the work back before the stream stops trying the same way. */
    maxRounds: z.number().int().min(MIN_REVIEW_ROUNDS).max(MAX_REVIEW_ROUNDS).default(DEFAULT_REVIEW_ROUNDS),
  })
  .readonly();

/**
 * One route of the policy: a runtime, with the model and the effort when the runtime has them, and
 * the route to use instead while the runtime refuses work for that model, or for all of its models.
 */
const PolicyRouteSchema = z
  .strictObject({
    ...RouteSchema.unwrap().shape,
    /**
     * Who does this work while this route is held, when the policy names one: work goes there and
     * comes back once the hold ends. Without it the work waits for this route. When both are held,
     * the work waits for the first of the two to take work again. It is a route of its own, with no
     * other route behind it.
     */
    whileHeld: RouteSchema.optional(),
  })
  .readonly();
export type PolicyRoute = z.infer<typeof PolicyRouteSchema>;

/**
 * Who does each kind of work. Only the one that implements is required. A plan and a review fall to
 * it when no other is named, with the route it names to use while it is held. The last three are
 * rungs of the ladder that a step climbs when it keeps failing, and a rung that is not named is
 * skipped. Every route may name the route to use while it is held: see `whileHeld`.
 */
const RoutesSchema = z
  .strictObject({
    implement: PolicyRouteSchema,
    /** Who turns an intent into the steps of a stream. */
    plan: PolicyRouteSchema.optional(),
    /** Who reads a change before it enters the trunk. Another family of models sees what the first missed. */
    review: PolicyRouteSchema.optional(),
    /** Who takes over a step that the usual route could not finish: the strongest model there is. */
    rescue: PolicyRouteSchema.optional(),
    interview: PolicyRouteSchema.optional(),
    /** Who reads what boros measured in its own work and proposes what to improve. Whoever plans, when not named. */
    propose: PolicyRouteSchema.optional(),
    /** Who says why a step keeps failing, before anyone else tries it. It reads the work and writes nothing. */
    diagnose: PolicyRouteSchema.optional(),
    /** Who tries the step after the rescue, one after the other and each once: other models, in this order. */
    compete: z.array(PolicyRouteSchema).max(MAX_CONTENDERS).default([]),
  })
  .readonly();

const ReplanSchema = z
  .strictObject({
    /**
     * How many times a stream gets a new plan of what is left, once nothing else finished a step.
     */
    times: z.number().int().min(MIN_REPLANS).max(MAX_REPLANS).default(DEFAULT_REPLANS),
  })
  .readonly();

const usd = (fallback: number) => z.number().min(MIN_BUDGET_USD).max(MAX_BUDGET_USD).default(fallback);

const BudgetSchema = z
  .strictObject({
    /** What one run may cost. The runtime stops the run when its own estimate passes this. */
    runUsd: usd(DEFAULT_RUN_BUDGET_USD),
    streamUsd: usd(DEFAULT_STREAM_BUDGET_USD),
    /** How long one run may take before it is stopped. */
    runMinutes: wholeMinutesInRange(MIN_RUN_MINUTES, MAX_RUN_MINUTES, DEFAULT_RUN_MINUTES),
  })
  .readonly();

const RevisitSchema = z
  .strictObject({
    /**
     * How many times boros takes up again, by itself, a stream that stopped for a reason that is not
     * in its work: something it needed failed. The count starts over each time the stream makes
     * progress: a new plan, a step sealed, its owner taking it up. Zero leaves every stopped stream
     * to its owner.
     */
    times: z.number().int().min(MIN_REVISITS).max(MAX_REVISITS).default(DEFAULT_REVISITS),
    /** How long boros waits after such a stream stopped before it takes it up again. */
    afterMinutes: wholeMinutesInRange(MIN_REVISIT_MINUTES, MAX_REVISIT_MINUTES, DEFAULT_REVISIT_MINUTES),
  })
  .readonly();

const EffectTriesSchema = z
  .strictObject({
    /** How long boros waits after the first failure of an effect before it tries the effect again. */
    firstPauseSeconds: z
      .number()
      .int()
      .min(MIN_EFFECT_FIRST_PAUSE_SECONDS)
      .max(MAX_EFFECT_FIRST_PAUSE_SECONDS)
      .default(DEFAULT_EFFECT_FIRST_PAUSE_SECONDS),
    /** The longest that the pause, which grows from one try to the next, may become. */
    maxPauseSeconds: z
      .number()
      .int()
      .min(MIN_EFFECT_MAX_PAUSE_SECONDS)
      .max(MAX_EFFECT_MAX_PAUSE_SECONDS)
      .default(DEFAULT_EFFECT_MAX_PAUSE_SECONDS),
  })
  .refine((tries) => tries.maxPauseSeconds >= tries.firstPauseSeconds, {
    message: "The longest pause between the tries of an effect cannot be shorter than the first.",
    path: ["maxPauseSeconds"],
  })
  .readonly();

const QuotaSchema = z
  .strictObject({
    retryMinutes: wholeMinutesInRange(
      MIN_QUOTA_RETRY_MINUTES,
      MAX_QUOTA_RETRY_MINUTES,
      DEFAULT_QUOTA_RETRY_MINUTES,
    ),
    /**
     * The longest that a runtime is held, counted from its refusal. A runtime that names a later
     * instant, as a weekly limit does, is asked again after this long, since its limit may be lifted
     * before that instant.
     */
    longestHoldMinutes: wholeMinutesInRange(
      MIN_LONGEST_HOLD_MINUTES,
      MAX_LONGEST_HOLD_MINUTES,
      DEFAULT_LONGEST_HOLD_MINUTES,
    ),
  })
  .readonly();

/**
 * What the owner may tune without programming. Every value has a declared range, and boros stays
 * correct for any value inside it. A key that is not declared here is refused, so a typing mistake
 * in a policy file is not a setting that silently does nothing. Only the routes have no default:
 * which runtimes exist is known by the entry point, not by the kernel.
 */
export const PolicySchema = z
  .strictObject({
    maxAttemptsPerStep: z
      .number()
      .int()
      .min(MIN_ATTEMPTS_PER_STEP)
      .max(MAX_ATTEMPTS_PER_STEP)
      .default(DEFAULT_ATTEMPTS_PER_STEP),
    maxRunsWithoutTurn: z
      .number()
      .int()
      .min(MIN_RUNS_WITHOUT_TURN)
      .max(MAX_RUNS_WITHOUT_TURN)
      .default(DEFAULT_RUNS_WITHOUT_TURN),
    maxStepsPerStream: z.number().int().min(MIN_STEPS_PER_STREAM).max(MAX_STEPS).optional(),
    maxDesignNoteChars: z
      .number()
      .int()
      .min(MIN_DESIGN_NOTE_CHARS)
      .max(MAX_DESIGN_NOTE_CHARS)
      .default(DEFAULT_DESIGN_NOTE_CHARS),
    /**
     * The number of streams that may be at work on this machine at once. Each holds one of these
     * places while a session of an agent, a gate of this machine or the way of its work into the
     * trunk is under way. A stream that waits only for the checks at its remote holds no place, so
     * another may start in it.
     */
    maxConcurrentStreams: z
      .number()
      .int()
      .min(MIN_CONCURRENT_STREAMS)
      .max(MAX_CONCURRENT_STREAMS)
      .default(DEFAULT_CONCURRENT_STREAMS),
    /**
     * How long a pass of the work of a boros that serves may be under way before the process ends
     * itself, so that the service starts it again. Zero never ends it.
     */
    longestPassMinutes: wholeMinutesInRange(MIN_PASS_MINUTES, MAX_PASS_MINUTES, DEFAULT_PASS_MINUTES),
    routes: RoutesSchema,
    budget: BudgetSchema.default(BudgetSchema.parse({})),
    quota: QuotaSchema.default(QuotaSchema.parse({})),
    revisit: RevisitSchema.default(RevisitSchema.parse({})),
    effectTries: EffectTriesSchema.default(EffectTriesSchema.parse({})),
    forgeReads: ForgeReadsSchema.default(ForgeReadsSchema.parse({})),
    risk: RiskSchema.default(RiskSchema.parse({})),
    gates: GatesSchema.default(GatesSchema.parse({})),
    review: ReviewSchema.default(ReviewSchema.parse({})),
    replan: ReplanSchema.default(ReplanSchema.parse({})),
    workspaces: WorkspacesSchema.default(WorkspacesSchema.parse({})),
    disk: DiskSchema.default(DiskSchema.parse({})),
    backup: BackupSchema.default(BackupSchema.parse({})),
    updateTrial: UpdateTrialSchema.default(UpdateTrialSchema.parse({})),
    health: HealthSchema.default(HealthSchema.parse({})),
  })
  .readonly();
export type Policy = z.infer<typeof PolicySchema>;
