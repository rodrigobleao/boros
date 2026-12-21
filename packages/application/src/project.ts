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
  })
  .readonly();
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;
