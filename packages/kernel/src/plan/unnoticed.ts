import { z } from "zod";
import { MAX_PATH_CHARS } from "./path-pattern.ts";

export const MAX_LINES_WITH_UNNOTICED_CHANGES = 20;
export const MAX_WRONG_AT_LINE_CHARS = 2_000;

const LineWithUnnoticedChangesSchema = z.object({
  path: z.string().min(1).max(MAX_PATH_CHARS),
  line: z.int().min(1),
  wrong: z.string().min(1).max(MAX_WRONG_AT_LINE_CHARS),
});

export const LinesWithUnnoticedChangesSchema = z
  .array(LineWithUnnoticedChangesSchema)
  .min(1)
  .max(MAX_LINES_WITH_UNNOTICED_CHANGES);

export const UnnoticedChangesSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("lines"), lines: LinesWithUnnoticedChangesSchema }),
  z.object({
    kind: z.literal("too_many_lines"),
    count: z.int().min(MAX_LINES_WITH_UNNOTICED_CHANGES + 1),
  }),
  z.object({ kind: z.literal("not_alone") }),
  z.object({ kind: z.literal("unreadable") }),
]);
export type UnnoticedChanges = z.infer<typeof UnnoticedChangesSchema>;
