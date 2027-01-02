import { z } from "zod";
import { CommitIdSchema } from "./plan.ts";
import { MAX_CHANGED_PATH_CHARS } from "./risk.ts";

export const MAX_NAMED_CLASHING_PATHS = 20;

export const ClashingSchema = z
  .object({
    count: z.number().int().min(1),
    paths: z.array(z.string().min(1).max(MAX_CHANGED_PATH_CHARS)).max(MAX_NAMED_CLASHING_PATHS),
  })
  .refine(({ count, paths }) => paths.length <= count)
  .readonly();
export type Clashing = z.infer<typeof ClashingSchema>;

export function countAndNameClashingPaths(clashing: readonly string[]): Clashing | undefined {
  if (clashing.length === 0) return undefined;
  const nameable = clashing.filter((path) => path.length <= MAX_CHANGED_PATH_CHARS);
  return { count: clashing.length, paths: nameable.slice(0, MAX_NAMED_CLASHING_PATHS) };
}

export const CommitsOfJoiningSchema = z.object({
  head: CommitIdSchema,
  from: CommitIdSchema,
  onto: CommitIdSchema,
});

export const JoinedClashSchema = CommitsOfJoiningSchema.extend({ files: ClashingSchema });
export type JoinedClash = Readonly<z.infer<typeof JoinedClashSchema>>;
