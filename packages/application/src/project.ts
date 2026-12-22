import {
  GateNameSchema,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  OrganizationIdSchema,
  ProjectIdSchema,
} from "@boros/kernel";
import { z } from "zod";

/** A gate is a command and its arguments. It is run as given, never through a shell. */
const MAX_COMMAND_PARTS = 32;
const MAX_COMMAND_PART_CHARS = 1_000;

const MIN_GATE_TIMEOUT_MS = MS_PER_SECOND;

/** Long enough for a full test suite, short enough that a hung gate is noticed. */
const DEFAULT_GATE_TIMEOUT_MS = 5 * MS_PER_MINUTE;
const MAX_GATE_TIMEOUT_MS = 30 * MS_PER_MINUTE;

/** More gates than this is a build system, not a set of checks. */
const MAX_GATES = 12;

const DEFAULT_TRUNK = "main";

/** Less than this pays for no work at all, and more is not a cap anyone watches by the week. */
const MIN_WEEKLY_BUDGET_USD = 0.01;
const MAX_WEEKLY_BUDGET_USD = 1_000_000;

/** A variable is a name as a shell accepts it, and a value short enough to be a path or a flag. */
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_VARIABLE_CHARS = 2_000;
const MAX_VARIABLES = 50;

export const GateSpecSchema = z
  .object({
    name: GateNameSchema,
    command: z.array(z.string().min(1).max(MAX_COMMAND_PART_CHARS)).min(1).max(MAX_COMMAND_PARTS),
    timeoutMs: z
      .number()
      .int()
      .min(MIN_GATE_TIMEOUT_MS)
      .max(MAX_GATE_TIMEOUT_MS)
      .default(DEFAULT_GATE_TIMEOUT_MS),
  })
  .readonly();
export type GateSpec = z.infer<typeof GateSpecSchema>;

/**
 * What boros needs to know about a project to work on it.
 * `repository` is the bare repository that boros owns. It never touches anyone's working copy.
 */
export const ProjectConfigSchema = z
  .object({
    id: ProjectIdSchema,
    organization: OrganizationIdSchema,
    repository: z.string().min(1),
    trunk: z.string().min(1).default(DEFAULT_TRUNK),
    gates: z.array(GateSpecSchema).max(MAX_GATES).default([]),
    /**
     * Commands that make a workspace ready to work in, such as installing what the project depends
     * on. They run before a run starts and again before every round of gates, so each one must be
     * quick when there is nothing left to do.
     */
    setup: z.array(GateSpecSchema).max(MAX_GATES).default([]),
    /**
     * Variables that the commands of the project and the agent get, such as the folder where a
     * package manager keeps its cache. Never a secret: an agent reads them.
     */
    environment: z
      .record(z.string().regex(VARIABLE_NAME), z.string().max(MAX_VARIABLE_CHARS))
      .refine((variables) => Object.keys(variables).length <= MAX_VARIABLES)
      .default({}),
    /**
     * What the work of the project may cost in any seven days. Once that is spent, no stream of the
     * project starts anything until enough of it is more than seven days old. Work under way goes
     * on. Left out, the project has no cap of its own.
     */
    weeklyBudgetUsd: z.number().min(MIN_WEEKLY_BUDGET_USD).max(MAX_WEEKLY_BUDGET_USD).optional(),
    /**
     * Where to tell that a stream of the project is over: an address that takes a notice as JSON.
     * `secretVariable` names a variable of the environment of boros whose value signs each notice.
     * The secret itself is never written here.
     */
    notices: z
      .strictObject({ url: z.url(), secretVariable: z.string().regex(VARIABLE_NAME).optional() })
      .optional(),
  })
  .readonly();
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;
