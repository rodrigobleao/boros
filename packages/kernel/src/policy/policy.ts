import { z } from "zod";
import { MICRO_USD_PER_USD } from "../shared/units.ts";
import { RiskSchema, TierSchema } from "../work/risk.ts";
import { type Route, RouteSchema } from "../work/run.ts";
import { DiskSchema } from "./disk.ts";

const MIN_ATTEMPTS_PER_STEP = 1;

/**
 * Two rounds of repair capture most of the gain there is to get. After that, something has to
 * change, which is the job of the resolution ladder and not of one more attempt.
 */
const DEFAULT_ATTEMPTS_PER_STEP = 2;

/** Above this a step is not being repaired, it is being rewritten by trial. */
const MAX_ATTEMPTS_PER_STEP = 5;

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

/** Room for a long plan with repairs, readings and a rescue. A stream that passes it goes in circles. */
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

const MIN_SHELVE_DAYS = 0;

/**
 * A stream that someone means to take up again is taken up within days. After three it is waiting for
 * a decision, and the packages installed in its folder, most of a gigabyte, are made again by the setup.
 */
const DEFAULT_SHELVE_DAYS = 3;

/** A year. A folder kept longer than this is kept for ever, which zero already says. */
const MAX_SHELVE_DAYS = 365;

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
const minutes = (min: number, max: number, fallback: number) =>
  z.number().int().min(min).max(max).default(fallback);

const GatesSchema = z
  .strictObject({
    /** How many times gates that refuse the work are asked again, on the same work, before that counts. */
    rerunsOnFailure: z.number().int().min(MIN_GATE_RERUNS).max(MAX_GATE_RERUNS).default(DEFAULT_GATE_RERUNS),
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
 * Who does each kind of work. Only the one that implements is required. A plan and a review fall to
 * it when no other is named. The last three are rungs of the ladder that a step climbs when it
 * keeps failing, and a rung that is not named is skipped.
 */
const RoutesSchema = z
  .strictObject({
    implement: RouteSchema,
    /** Who turns an intent into the steps of a stream. */
    plan: RouteSchema.optional(),
    /** Who reads a change before it enters the trunk. Another family of models sees what the first missed. */
    review: RouteSchema.optional(),
    /** Who takes over a step that the usual route could not finish: the strongest model there is. */
    rescue: RouteSchema.optional(),
    /** Who reads what boros measured in its own work and proposes what to improve. Whoever plans, when not named. */
    propose: RouteSchema.optional(),
    /** Who says why a step keeps failing, before anyone else tries it. It reads the work and writes nothing. */
    diagnose: RouteSchema.optional(),
    /** Who tries the step after the rescue, one after the other and each once: other models, in this order. */
    compete: z.array(RouteSchema).max(MAX_CONTENDERS).default([]),
  })
  .readonly();

const ReplanSchema = z
  .strictObject({
    /**
     * How many times a stream gets a new plan of what is left, once nothing else finished a step.
     * Zero parks the stream there.
     */
    times: z.number().int().min(MIN_REPLANS).max(MAX_REPLANS).default(DEFAULT_REPLANS),
  })
  .readonly();

const usd = (fallback: number) => z.number().min(MIN_BUDGET_USD).max(MAX_BUDGET_USD).default(fallback);

const BudgetSchema = z
  .strictObject({
    /** What one run may cost. The runtime stops the run when its own estimate passes this. */
    runUsd: usd(DEFAULT_RUN_BUDGET_USD),
    /** What all the runs of a stream may cost. No run starts once this is spent. */
    streamUsd: usd(DEFAULT_STREAM_BUDGET_USD),
    /** How long one run may take before it is stopped. */
    runMinutes: minutes(MIN_RUN_MINUTES, MAX_RUN_MINUTES, DEFAULT_RUN_MINUTES),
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
    afterMinutes: minutes(MIN_REVISIT_MINUTES, MAX_REVISIT_MINUTES, DEFAULT_REVISIT_MINUTES),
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
    retryMinutes: minutes(MIN_QUOTA_RETRY_MINUTES, MAX_QUOTA_RETRY_MINUTES, DEFAULT_QUOTA_RETRY_MINUTES),
    /**
     * The longest that a runtime is held, counted from its refusal. A runtime that names a later
     * instant, as a weekly limit does, is asked again after this long, since its limit may be lifted
     * before that instant.
     */
    longestHoldMinutes: minutes(
      MIN_LONGEST_HOLD_MINUTES,
      MAX_LONGEST_HOLD_MINUTES,
      DEFAULT_LONGEST_HOLD_MINUTES,
    ),
  })
  .readonly();

const WorkspacesSchema = z
  .strictObject({
    /**
     * After how many days a parked stream gives the folder of its workspace back. What the folder held
     * is kept in the repository, and comes back when the stream is taken up again. Zero never does it.
     */
    shelveAfterDays: z.number().int().min(MIN_SHELVE_DAYS).max(MAX_SHELVE_DAYS).default(DEFAULT_SHELVE_DAYS),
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
    longestPassMinutes: minutes(MIN_PASS_MINUTES, MAX_PASS_MINUTES, DEFAULT_PASS_MINUTES),
    routes: RoutesSchema,
    budget: BudgetSchema.default(BudgetSchema.parse({})),
    quota: QuotaSchema.default(QuotaSchema.parse({})),
    revisit: RevisitSchema.default(RevisitSchema.parse({})),
    effectTries: EffectTriesSchema.default(EffectTriesSchema.parse({})),
    risk: RiskSchema.default(RiskSchema.parse({})),
    gates: GatesSchema.default(GatesSchema.parse({})),
    review: ReviewSchema.default(ReviewSchema.parse({})),
    replan: ReplanSchema.default(ReplanSchema.parse({})),
    workspaces: WorkspacesSchema.default(WorkspacesSchema.parse({})),
    disk: DiskSchema.default(DiskSchema.parse({})),
  })
  .readonly();
export type Policy = z.infer<typeof PolicySchema>;

/** Whose hands a stream is in: the ones it was handed to when its usual route could not finish a step. */
export type Hands = { readonly rescued: boolean; readonly contender: number | undefined };

/**
 * Who carries out a run of a step: the usual route, the rescue once the stream was handed to it, or
 * the contender that took it after the rescue.
 */
export function routeOf(policy: Policy, hands: Hands): Route {
  const { implement, rescue, compete } = policy.routes;
  // No place is the place of a stream that no contender holds, or of one whose contender the policy no longer names.
  const contender = compete.find((_, place) => place === hands.contender);
  return contender ?? (hands.rescued ? (rescue ?? implement) : implement);
}

/** Who plans a stream: the route named for it, or the one that implements when there is no other. */
export function plannerOf(policy: Policy): Route {
  return policy.routes.plan ?? policy.routes.implement;
}

/** Who proposes what boros improves by itself: the route named for it, or whoever plans when there is no other. */
export function proposerOf(policy: Policy): Route {
  return policy.routes.propose ?? plannerOf(policy);
}

/** Who reviews a change: the route named for it, or the one that implements when there is no other. */
export function reviewerOf(policy: Policy): Route {
  return policy.routes.review ?? policy.routes.implement;
}

/** What a stream may spend, in the unit that usage is counted in. */
export function streamBudgetMicroUsd(policy: Policy): number {
  return policy.budget.streamUsd * MICRO_USD_PER_USD;
}
