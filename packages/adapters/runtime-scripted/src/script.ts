import { isAbsolute, normalize, sep } from "node:path";
import { MS_PER_MINUTE } from "@boros/kernel";
import { z } from "zod";

/** A script is a handful of steps written by hand. More than this is not a test fixture. */
const MAX_ACTIONS = 50;
const MAX_PATH_CHARS = 300;
const MAX_CONTENT_CHARS = 100_000;
const MAX_WAIT_MS = MS_PER_MINUTE;
const GIT_FOLDER = ".git";

/** A path inside the workspace: relative, never climbing out, never into the folder of git. */
function staysInside(path: string): boolean {
  const parts = normalize(path).split(sep);
  return !isAbsolute(path) && !parts.includes("..") && parts[0] !== GIT_FOLDER && parts[0] !== "";
}

const PathSchema = z.string().min(1).max(MAX_PATH_CHARS).refine(staysInside, {
  message: "A script may only touch files inside the workspace.",
});

const ActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("write"), path: PathSchema, content: z.string().max(MAX_CONTENT_CHARS) }),
  /** Adds to the end of a file, so that every run of the same script leaves the file different. */
  z.object({ kind: z.literal("append"), path: PathSchema, content: z.string().max(MAX_CONTENT_CHARS) }),
  z.object({ kind: z.literal("remove"), path: PathSchema }),
  z.object({ kind: z.literal("wait"), ms: z.number().int().min(0).max(MAX_WAIT_MS) }),
  /**
   * Ends the run as one that the runtime could not take, to be tried again after `ms`. It does so
   * once: it leaves `marker` in the workspace, and the run that finds the marker removes it and goes on.
   */
  z.object({
    kind: z.literal("postpone"),
    ms: z.number().int().min(0).max(MAX_WAIT_MS),
    marker: PathSchema,
  }),
  /** Fails the run. With `untilAttempt`, it fails only the attempts before that one. */
  z.object({
    kind: z.literal("fail"),
    why: z.string().min(1),
    untilAttempt: z.number().int().min(1).optional(),
  }),
]);
export type Action = z.infer<typeof ActionSchema>;

/** The instructions of a step, when the step is carried out by the scripted runtime. */
export const ScriptSchema = z.object({ actions: z.array(ActionSchema).max(MAX_ACTIONS) });
export type Script = z.infer<typeof ScriptSchema>;

/** Reads a script from the instructions of a step. Says why when the instructions are not a script. */
export function parseScript(instructions: string): { script: Script } | { problem: string } {
  try {
    const parsed = ScriptSchema.safeParse(JSON.parse(instructions));
    if (parsed.success) return { script: parsed.data };
    return { problem: parsed.error.issues.map((issue) => issue.message).join(" ") };
  } catch {
    return { problem: "The instructions are not JSON." };
  }
}
