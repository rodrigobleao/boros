import { z } from "zod";
import { StreamIdSchema } from "../shared/ids.ts";

/** A stream is one feature. A plan longer than this is several streams. */
export const MAX_STEPS = 20;

export const MAX_TITLE_CHARS = 120;

/** Room for a detailed step, and small enough to keep the first read of an agent cheap. */
export const MAX_INSTRUCTIONS_CHARS = 20_000;

// why: a plan of one step is shown to its reviewer whole, however much that step asks; held by "is told the whole of a plan of one step that asks as much as a step may"
export const MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS = 20_000;

// why: an issue is taken whole, so this holds the longest title and text of GitHub, 65,792 characters, and twice as much again of comments; held by "holds the longest issue of GitHub with twice as much again of comments"
export const MAX_INTENT_CHARS = 200_000;

// why: a protection alone, since a request that needs more than it aims at loses nothing below this; held by "is refused when boros asks it of itself in one character more than it may"
export const MAX_OWN_REQUEST_CHARS = 8_000;

// why: advice to whoever writes a request, and no check refuses one for passing it; held by "is taken whole when boros asks it of itself in more than it aims at"
export const TARGET_OWN_REQUEST_CHARS = 2_000;

/** What a run or a gate says about itself. The detail stays in a file, not in the event log. */
export const MAX_SUMMARY_CHARS = 500;

/** Steps are counted from here. */
export const FIRST_STEP = 0;

/** Attempts at a step are counted from here. */
export const FIRST_ATTEMPT = 1;

/** The longest name of a gate, as written in the configuration of a project. */
export const MAX_GATE_NAME_CHARS = 60;
export const GateNameSchema = z.string().min(1).max(MAX_GATE_NAME_CHARS);

export const TitleSchema = z.string().min(1).max(MAX_TITLE_CHARS);

/** What the agent is asked to do in a step. The kernel carries it and never reads it. */
export const InstructionsSchema = z.string().min(1).max(MAX_INSTRUCTIONS_CHARS);

export const MAX_STEP_PATH_PATTERNS = 50;
export const MAX_STEP_PATH_PATTERN_CHARS = 400;

export const StepPathPatternSchema = z.string().min(1).max(MAX_STEP_PATH_PATTERN_CHARS);

export const StepPathsSchema = z.array(StepPathPatternSchema).min(1).max(MAX_STEP_PATH_PATTERNS).readonly();

export const StepSchema = z
  .object({ title: TitleSchema, instructions: InstructionsSchema, paths: StepPathsSchema.optional() })
  .readonly();
export type Step = z.infer<typeof StepSchema>;

export const PlanSchema = z.array(StepSchema).min(1).max(MAX_STEPS).readonly();
export type Plan = z.infer<typeof PlanSchema>;

export const IntentSchema = z.string().min(1).max(MAX_INTENT_CHARS);
export const OwnRequestSchema = z.string().min(1).max(MAX_OWN_REQUEST_CHARS);

/** A plan that rests on more assumptions than this was made from an intent that says too little. */
export const MAX_ASSUMPTIONS = 10;

/**
 * What whoever planned took for granted where the intent did not say. boros does not ask: it writes
 * down how it understood the request, and goes on.
 */
export const AssumptionsSchema = z.array(z.string().min(1).max(MAX_SUMMARY_CHARS)).max(MAX_ASSUMPTIONS);
export type Assumptions = readonly string[];

/** A request that boros makes for itself rests on a few lines of what it measured, not on all of it. */
export const MAX_EVIDENCE_LINES = 5;

/**
 * What a request that boros made for itself rests on: lines of what it measured in the work of the
 * project, word for word. The kernel carries them and never reads them.
 */
export const EvidenceSchema = z
  .array(z.string().min(1).max(MAX_SUMMARY_CHARS))
  .min(1)
  .max(MAX_EVIDENCE_LINES);

// why: an accepted answer of an interview opens at most eight units; held by "may name as many streams as an accepted answer of an interview opens units"
export const MAX_AFTER_STREAMS = 8;

export const AfterSchema = z
  .array(StreamIdSchema)
  .min(1)
  .max(MAX_AFTER_STREAMS)
  .refine((names) => new Set(names).size === names.length, { error: "a stream is named twice" });
export type After = z.infer<typeof AfterSchema>;

export const StepIndexSchema = z.number().int().min(FIRST_STEP);

/**
 * A stream asks one thing of the outside world at a time, and numbers what it asks. A report says
 * which ask it answers, so one that arrives twice, or late, answers nothing.
 */
export const AskSchema = z.number().int().positive();

/** The ask of a stream that asked nothing yet. */
export const NOTHING_ASKED = 0;
export const AttemptSchema = z.number().int().min(FIRST_ATTEMPT);
export const SummarySchema = z.string().max(MAX_SUMMARY_CHARS);

/** The full name of a commit: a SHA-1 or a SHA-256 in lower-case hexadecimal. */
export const CommitIdSchema = z
  .string()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
  .brand("CommitId");
export type CommitId = z.infer<typeof CommitIdSchema>;

/** The shortest abbreviation of a commit that git itself prints. */
export const MIN_COMMIT_PREFIX_CHARS = 7;

/** The full name of a commit under SHA-256, the longer of the two. */
export const MAX_COMMIT_ID_CHARS = 64;

/**
 * A beginning of the name of a commit, as boros and git print it, or the whole name. It is never
 * looked up: it is compared with the one commit it has to be, so it cannot name another one.
 */
export const CommitPrefixSchema = z
  .string()
  .min(MIN_COMMIT_PREFIX_CHARS)
  .max(MAX_COMMIT_ID_CHARS)
  .regex(/^[0-9a-f]+$/);

export const GatePurposeSchema = z.enum(["step", "change", "integration", "entry"]);
export type GatePurpose = z.infer<typeof GatePurposeSchema>;

export const PurposeReachingRemoteSchema = GatePurposeSchema.exclude(["entry"]);
export type PurposeReachingRemote = z.infer<typeof PurposeReachingRemoteSchema>;

export const ParkReasonSchema = z.enum([
  "attempts_exhausted",
  "runs_without_turn",
  "out_of_reach",
  "could_not_run",
  "blocked_outside",
  "vendor_refused_request",
  "conflict",
  "broken_after_rebase",
  "effect_failed",
  "budget_exhausted",
  "ended_by_analyst",
  "planning_failed",
  "review_not_converging",
  "review_failed",
  "needs_authorization",
  "cancelled",
  "after_ended",
]);
export type ParkReason = z.infer<typeof ParkReasonSchema>;
