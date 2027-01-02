import { z } from "zod";
import { InstantSchema } from "../shared/instant.ts";
import { ClashingSchema } from "./clashing-paths.ts";
import { partNamedFields } from "./part-of-boros.ts";
import { CommitIdSchema, GateNameSchema, MAX_STEPS, StepIndexSchema, SummarySchema } from "./plan.ts";
import { UnnoticedChangesSchema } from "./unnoticed.ts";

/** Names travel in files and logs, so they stay short. */
const MAX_NAME_CHARS = 80;

/** A runtime names its sessions as it likes. The kernel carries the name and never reads it. */
export const MAX_SESSION_CHARS = 200;

/** The end of what a gate printed: enough to see which check failed without opening the file. */
export const MAX_GATE_DETAIL_CHARS = 2_000;

// why: a log may hold a refusal as long as this, and with a smaller limit it could not be read again; held by "is still read when it is 6,000 characters long, as a log may hold it"
export const MAX_REMOTE_REFUSAL_DETAIL_CHARS = 6_000;

/** The name of a runtime, as the entry point registers it. The kernel never learns which vendors exist. */
export const RuntimeNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]*$/)
  .max(MAX_NAME_CHARS);
export type RuntimeName = z.infer<typeof RuntimeNameSchema>;

/** The name of a model, spelled as the policy spells it in a route. Only the runtime knows the names. */
export const ModelNameSchema = z.string().min(1).max(MAX_NAME_CHARS);

export const EffortSchema = z.enum(["low", "medium", "high", "xhigh", "max"]);

/** Who carries out a run: a runtime, with the model and the effort when the runtime has them. */
export const RouteSchema = z
  .strictObject({
    runtime: RuntimeNameSchema,
    model: ModelNameSchema.optional(),
    effort: EffortSchema.optional(),
    /** A named way of running the runtime, when it has more than one. Only the runtime knows the names. */
    variant: RuntimeNameSchema.optional(),
  })
  .readonly();
export type Route = z.infer<typeof RouteSchema>;

export const StartSchema = z.object({ route: RouteSchema, standsInFor: RouteSchema.optional() });

/**
 * A runtime that could not take work before an instant: which runtime, until when and what it said.
 * With `model`, only that model of the runtime is held. Without it, the whole runtime is.
 */
export const HoldSchema = z.object({
  runtime: RuntimeNameSchema,
  model: ModelNameSchema.optional(),
  until: InstantSchema,
  why: SummarySchema,
});

export const SessionRefSchema = z.string().min(1).max(MAX_SESSION_CHARS);

const CountSchema = z.number().int().nonnegative();

export const RefusalReasonSchema = z.enum([
  "outside_workspace",
  "reads_only",
  "not_for_a_run",
  "denied_by_runtime",
]);
export type RefusalReason = z.infer<typeof RefusalReasonSchema>;

export const RefusalsSchema = z.partialRecord(RefusalReasonSchema, CountSchema).readonly();

/**
 * What a run consumed. The four token counts do not overlap, so their sum is every token the models
 * read or wrote. The cost is an estimate at list prices in millionths of a dollar: whole numbers add
 * up without rounding.
 */
export const RunUsageSchema = z
  .object({
    inputTokens: CountSchema,
    cacheWriteTokens: CountSchema,
    cacheReadTokens: CountSchema,
    outputTokens: CountSchema,
    costMicroUsd: CountSchema,
    durationMs: CountSchema,
    turns: CountSchema,
    commandsMs: CountSchema.optional(),
    notKnown: z.literal(true).optional(),
    longestSilenceMs: CountSchema.optional(),
    toolOpenAtEnd: z.boolean().optional(),
    cacheWrite5mTokens: CountSchema.optional(),
    cacheWrite1hTokens: CountSchema.optional(),
    firstTurnCacheReadTokens: CountSchema.optional(),
    largestContextTokens: CountSchema.optional(),
    model: ModelNameSchema.optional(),
    refusals: RefusalsSchema.optional(),
  })
  .readonly();
export type RunUsage = z.infer<typeof RunUsageSchema>;

export const NO_USAGE: RunUsage = {
  inputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
  costMicroUsd: 0,
  durationMs: 0,
  turns: 0,
};

export function addUsage(left: RunUsage, right: RunUsage): RunUsage {
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    cacheWriteTokens: left.cacheWriteTokens + right.cacheWriteTokens,
    cacheReadTokens: left.cacheReadTokens + right.cacheReadTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    costMicroUsd: left.costMicroUsd + right.costMicroUsd,
    durationMs: left.durationMs + right.durationMs,
    turns: left.turns + right.turns,
  };
}

/** Every token the models read or wrote, cached or not. */
export function totalTokens(usage: RunUsage): number {
  return usage.inputTokens + usage.cacheWriteTokens + usage.cacheReadTokens + usage.outputTokens;
}

/** A review names at most this many problems. More than that is a change to redo, not to fix. */
export const MAX_FINDINGS = 10;
export const MAX_FINDING_CHARS = 600;
export const MAX_FINDING_PATH_CHARS = 400;

/**
 * One problem that a review found: where it is, what is wrong, and what shows it. A finding with no
 * evidence is an opinion, and an opinion does not send work back.
 */
export const FindingSchema = z.object({
  path: z.string().min(1).max(MAX_FINDING_PATH_CHARS),
  line: z.number().int().positive().optional(),
  problem: z.string().min(1).max(MAX_FINDING_CHARS),
  evidence: z.string().min(1).max(MAX_FINDING_CHARS),
  againstStep: StepIndexSchema.optional(),
  needsCurrentTrunk: z.literal(true).optional(),
  ...partNamedFields,
});
export type Finding = z.infer<typeof FindingSchema>;

export const FindingsSchema = z.array(FindingSchema).min(1).max(MAX_FINDINGS);

/** What a gate said when it refused the work: which gate, and the end of what it printed. */
export const GateFailureSchema = z.object({
  gate: GateNameSchema,
  detail: z.string().max(MAX_REMOTE_REFUSAL_DETAIL_CHARS),
});
export type GateFailure = z.infer<typeof GateFailureSchema>;

function areInOrderEachOnce(steps: readonly number[]): boolean {
  return steps.every((step, index) => steps.slice(0, index).every((earlier) => earlier < step));
}

export const WritingStepsSchema = z
  .array(StepIndexSchema)
  .min(1)
  .max(MAX_STEPS)
  .refine(areInOrderEachOnce, { error: "the steps are not in order, each once" })
  .readonly();

export const ChangeFailureSchema = GateFailureSchema.extend({
  writtenBySteps: WritingStepsSchema.optional(),
});

const JUDGED_ON_TRUNK = { trunkUnder: CommitIdSchema.optional() };

// why: a round runs at most each command of the setup and each gate that a project file may name; held by "keeps the time of every command of the longest round that a project file may ask for"
export const MAX_TIMED_COMMANDS = 100;

export const GateTimeSchema = z.object({
  gate: GateNameSchema,
  tookMs: CountSchema,
  limitMs: CountSchema,
});
export type GateTime = z.infer<typeof GateTimeSchema>;

export const timedFields = { times: z.array(GateTimeSchema).max(MAX_TIMED_COMMANDS).optional() };

export const RefusalInRoundSchema = ChangeFailureSchema.extend({
  ...JUDGED_ON_TRUNK,
  ...timedFields,
  unnoticedChanges: UnnoticedChangesSchema.optional(),
});
export const DoubtInRoundSchema = GateFailureSchema.extend({ ...JUDGED_ON_TRUNK, ...timedFields });
export const NotRunInRoundSchema = GateFailureSchema.extend(timedFields);

export const MAX_PASSED_GATES = 100;

export const GatePassSchema = z.object({
  commit: CommitIdSchema.optional(),
  gates: z.array(GateNameSchema).max(MAX_PASSED_GATES).optional(),
  remote: z.literal(true).optional(),
  ...JUDGED_ON_TRUNK,
  ...timedFields,
});

export const TimeWentToSchema = z.enum(["commands", "model", "not_known"]);
export type TimeWentTo = z.infer<typeof TimeWentToSchema>;

export const AttemptsExhaustedFailureSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("run_failed"), why: SummarySchema }),
  z.object({ kind: z.literal("past_limit"), why: SummarySchema, timeWentTo: TimeWentToSchema }),
  z.object({ kind: z.literal("gate_failed"), ...GateFailureSchema.shape }),
  z.object({ kind: z.literal("conflict"), clashing: ClashingSchema.optional() }),
  z.object({ kind: z.literal("change_refused"), ...ChangeFailureSchema.shape }),
]);
export type AttemptsExhaustedFailure = z.infer<typeof AttemptsExhaustedFailureSchema>;

/**
 * Why a run that finished was not enough: it said so itself, a gate refused its work, a review
 * found problems in it, the trunk took other work first that changed the same lines, or the trunk
 * moved under it and a gate refused the work once it was put on top, with no clash of lines.
 */
export const StepFailureSchema = z.discriminatedUnion("kind", [
  ...AttemptsExhaustedFailureSchema.options,
  z.object({ kind: z.literal("out_of_reach"), why: SummarySchema }),
  z.object({ kind: z.literal("review_rejected"), findings: FindingsSchema }),
  z.object({ kind: z.literal("broken_after_rebase"), ...ChangeFailureSchema.shape }),
]);
export type StepFailure = z.infer<typeof StepFailureSchema>;

export const FeedbackSchema = z.discriminatedUnion("kind", [
  ...StepFailureSchema.options,
  z.object({
    kind: z.literal("asked_by_analyst"),
    why: SummarySchema.min(1),
    ladderEndedOn: AttemptsExhaustedFailureSchema.optional(),
  }),
]);
export type Feedback = z.infer<typeof FeedbackSchema>;

/** The cause of a failure is a sentence or two. */
export const MAX_DIAGNOSIS_CAUSE_CHARS = 600;

/** Room to quote the lines, or the end of what a command printed, that show the cause. */
export const MAX_DIAGNOSIS_EVIDENCE_CHARS = 2_000;

/** What to do differently is a few sentences. More than that is a plan, and a diagnosis writes none. */
export const MAX_DIAGNOSIS_ADVICE_CHARS = 1_000;

/**
 * Why a step keeps failing, as someone who read the work and wrote nothing tells it: the cause,
 * what shows it, and the advice for whoever tries the step next.
 */
export const DiagnosisSchema = z.object({
  cause: z.string().min(1).max(MAX_DIAGNOSIS_CAUSE_CHARS),
  evidence: z.string().min(1).max(MAX_DIAGNOSIS_EVIDENCE_CHARS),
  advice: z.string().min(1).max(MAX_DIAGNOSIS_ADVICE_CHARS),
});
export type Diagnosis = z.infer<typeof DiagnosisSchema>;

/**
 * What a run goes on from, when it is not the first run of its step: the feedback on the last one,
 * whether that one was cut short, and its session when the runtime can pick it up again.
 */
export const ContinuationSchema = z.object({
  feedback: StepFailureSchema.optional(),
  interrupted: z.boolean(),
  faultOutside: SummarySchema.optional(),
  session: SessionRefSchema.optional(),
  /** Set when the work of the runs before was put aside: this run starts the step again in a clean workspace. */
  clean: z.boolean().optional(),
});
export type Continuation = z.infer<typeof ContinuationSchema>;
