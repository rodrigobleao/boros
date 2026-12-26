import { isAbsolute, normalize, sep } from "node:path";
import { MS_PER_MINUTE } from "@boros/kernel";
import { z } from "zod";

const MAX_ACTIONS_OF_HANDWRITTEN_SCRIPT = 50;
const MAX_PATH_CHARS = 300;
const MAX_CONTENT_CHARS = 100_000;
const MAX_WAIT_MS = MS_PER_MINUTE;
const GIT_FOLDER = ".git";

function isInsideWorkspaceAndOutsideGit(path: string): boolean {
  const parts = normalize(path).split(sep);
  return !isAbsolute(path) && !parts.includes("..") && parts[0] !== GIT_FOLDER && parts[0] !== "";
}

const PathSchema = z.string().min(1).max(MAX_PATH_CHARS).refine(isInsideWorkspaceAndOutsideGit, {
  message: "A script may only touch files inside the workspace.",
});

const ActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("write"), path: PathSchema, content: z.string().max(MAX_CONTENT_CHARS) }),
  z.object({ kind: z.literal("append"), path: PathSchema, content: z.string().max(MAX_CONTENT_CHARS) }),
  z.object({ kind: z.literal("remove"), path: PathSchema }),
  z.object({ kind: z.literal("wait"), ms: z.number().int().min(0).max(MAX_WAIT_MS) }),
  z.object({
    kind: z.literal("postpone"),
    ms: z.number().int().min(0).max(MAX_WAIT_MS),
    marker: PathSchema,
  }),
  z.object({
    kind: z.literal("fail"),
    why: z.string().min(1),
    untilAttempt: z.number().int().min(1).optional(),
  }),
  z.object({ kind: z.literal("out_of_reach"), why: z.string().min(1) }),
]);
export type Action = z.infer<typeof ActionSchema>;

export const ScriptSchema = z.object({
  actions: z.array(ActionSchema).max(MAX_ACTIONS_OF_HANDWRITTEN_SCRIPT),
});
export type Script = z.infer<typeof ScriptSchema>;

export function parseScript(instructions: string): { script: Script } | { problem: string } {
  try {
    const parsed = ScriptSchema.safeParse(JSON.parse(instructions));
    if (parsed.success) return { script: parsed.data };
    return { problem: parsed.error.issues.map((issue) => issue.message).join(" ") };
  } catch {
    return { problem: "The instructions are not JSON." };
  }
}
