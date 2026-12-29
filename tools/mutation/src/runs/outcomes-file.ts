import { writeFileSync } from "node:fs";
import { z } from "zod";
import { type Outcome, RESULTS } from "./outcome.ts";

export const OutcomesFileSchema = z.array(
  z.strictObject({
    file: z.string(),
    line: z.int().min(1),
    shown: z.string(),
    result: z.enum(RESULTS),
  }),
);

export type OutcomesFile = z.infer<typeof OutcomesFileSchema>;

export function writeOutcomesFile(path: string, outcomes: readonly Outcome[]): void {
  const listed: OutcomesFile = outcomes.map(({ mutant, result }) => ({
    file: mutant.file,
    line: mutant.line,
    shown: mutant.shown,
    result,
  }));
  writeFileSync(path, JSON.stringify(listed));
}
