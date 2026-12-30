import { z } from "zod";
import { matchesAny } from "../shared/glob.ts";

export const MAX_PATH_CHARS = 400;

const PatternTextSchema = z.string().min(1).max(MAX_PATH_CHARS);

export function pathPatternSchemaOf(textSchema: z.ZodString) {
  return z.union([textSchema, z.strictObject({ path: textSchema, toCome: z.literal(true) })], {
    error: "A pattern is a text, or { path: <the text>, toCome: true } when its files are to come.",
  });
}

export const PathPatternSchema = pathPatternSchemaOf(PatternTextSchema);
export type PathPattern = z.infer<typeof PathPatternSchema>;

export function pathOfPattern(pattern: PathPattern): string {
  return typeof pattern === "string" ? pattern : pattern.path;
}

export function isPatternToCome(pattern: PathPattern): boolean {
  return typeof pattern !== "string";
}

export function listPathsToCome(patterns: readonly PathPattern[]): string[] {
  return patterns.filter(isPatternToCome).map(pathOfPattern);
}

export function isInPatterns(patterns: readonly PathPattern[], path: string): boolean {
  return matchesAny(patterns.map(pathOfPattern), path);
}
