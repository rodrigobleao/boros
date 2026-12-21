import {
  EffectIdSchema,
  InstantSchema,
  RouteSchema,
  RunUsageSchema,
  SessionRefSchema,
  StreamIdSchema,
} from "@boros/kernel";
import { z } from "zod";

/**
 * What crosses the line between boros and whatever carries out a run. A run may happen in another
 * process, so the request and the report are data with a schema, never objects with behavior.
 */

const MAX_PATH_CHARS = 1_000;
const MAX_LISTED = 200;

/** The longest name a host can have. */
const MAX_DOMAIN_CHARS = 253;

/** The instructions of a step, the frame around them and the end of what a gate printed. */
const MAX_BRIEF_CHARS = 40_000;

/** What a runtime says about how a run ended. It is clipped again before it becomes an event. */
const MAX_ENDING_CHARS = 10_000;

const PathSchema = z.string().min(1).max(MAX_PATH_CHARS);

/**
 * What an effect is called outside the store: its stream and its own id. A run or a round of gates
 * that is asked for twice carries the same name both times, so whoever carries it out can tell.
 */
export const EffectRefSchema = z.object({ stream: StreamIdSchema, id: EffectIdSchema }).readonly();
export type EffectRef = z.infer<typeof EffectRefSchema>;

/**
 * What the work of an agent may touch, whatever the vendor of its runtime. Each runtime turns this
 * into its own sandbox. The workspace of the run is always writable and is not listed here.
 */
export const IsolationSchema = z
  .strictObject({
    /** Folders a run may write besides its workspace, such as the cache of a package manager. */
    writablePaths: z.array(PathSchema).max(MAX_LISTED).default([]),
    /** Files and folders a run may never read: keys, tokens, the database of boros. */
    deniedReadPaths: z.array(PathSchema).max(MAX_LISTED).default([]),
    /** Hosts a run may reach besides those its own runtime needs. */
    allowedDomains: z.array(z.string().min(1).max(MAX_DOMAIN_CHARS)).max(MAX_LISTED).default([]),
    /**
     * Whether the commands of the gates are held to the same limits. They run what an agent wrote,
     * so they are, unless boros itself already runs somewhere that is isolated as a whole.
     */
    gates: z.enum(["sandboxed", "open"]).default("sandboxed"),
  })
  .readonly();
export type Isolation = z.infer<typeof IsolationSchema>;

/** What the agent is told: `opening` to a session that starts now, `followUp` to one picked up again. */
export const BriefSchema = z
  .object({
    opening: z.string().min(1).max(MAX_BRIEF_CHARS),
    followUp: z.string().min(1).max(MAX_BRIEF_CHARS).optional(),
  })
  .readonly();
export type Brief = z.infer<typeof BriefSchema>;

export const RunLimitsSchema = z
  .object({ costUsd: z.number().positive(), timeoutMs: z.number().int().positive() })
  .readonly();
export type RunLimits = z.infer<typeof RunLimitsSchema>;

export const RunRequestSchema = z
  .object({
    run: EffectRefSchema,
    workspace: z.object({ stream: StreamIdSchema, path: PathSchema }).readonly(),
    step: z.number().int().nonnegative(),
    attempt: z.number().int().positive(),
    route: RouteSchema,
    /** The step as it was planned. A runtime without a model reads this instead of the brief. */
    instructions: z.string().min(1),
    brief: BriefSchema,
    /** The session of the last run of the step, when there is one to pick up. */
    session: SessionRefSchema.optional(),
    limits: RunLimitsSchema,
    isolation: IsolationSchema,
    /** Variables of the project that the agent gets on top of what its runtime passes on. */
    environment: z.record(z.string(), z.string()).default({}),
  })
  .readonly();
export type RunRequest = z.infer<typeof RunRequestSchema>;

/**
 * How a run ended, as its runtime tells it. `postponed` means the runtime could not take the work,
 * with the instant it takes work again when the runtime knows it.
 */
export const RunEndingSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("succeeded"), summary: z.string().max(MAX_ENDING_CHARS) }),
  z.object({ kind: z.literal("failed"), why: z.string().max(MAX_ENDING_CHARS) }),
  z.object({
    kind: z.literal("postponed"),
    why: z.string().max(MAX_ENDING_CHARS),
    until: InstantSchema.optional(),
  }),
]);
export type RunEnding = z.infer<typeof RunEndingSchema>;

export const RunReportSchema = z
  .object({ ending: RunEndingSchema, usage: RunUsageSchema, session: SessionRefSchema.optional() })
  .readonly();
export type RunReport = z.infer<typeof RunReportSchema>;

/** What an agent answers at the end of a run. `blocked` is an honest answer, not a fault. */
export const RunVerdictSchema = z.object({
  status: z.enum(["done", "blocked"]),
  summary: z.string().min(1).max(MAX_ENDING_CHARS),
});
export type RunVerdict = z.infer<typeof RunVerdictSchema>;

/**
 * The same answer as a JSON Schema, for runtimes that hold the model to one. It carries no length
 * limits because those runtimes do not enforce them: the schema above checks what comes back.
 */
export const RUN_VERDICT_JSON_SCHEMA = {
  type: "object",
  properties: {
    status: {
      type: "string",
      enum: ["done", "blocked"],
      description: "done when the step is complete and the checks pass; blocked when you could not finish it",
    },
    summary: {
      type: "string",
      description: "One or two sentences: what you did, or what stops you",
    },
  },
  required: ["status", "summary"],
  additionalProperties: false,
} as const;

export function endingOf(verdict: RunVerdict): RunEnding {
  return verdict.status === "done"
    ? { kind: "succeeded", summary: verdict.summary }
    : { kind: "failed", why: verdict.summary };
}
