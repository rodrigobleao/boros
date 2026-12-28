import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { WORKFLOW_PATH } from "./workflows.ts";

export const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..", "..", "..", "..");

const StepSchema = z.object({
  id: z.string().optional(),
  if: z.string().optional(),
  env: z.record(z.string(), z.unknown()).optional(),
  run: z.string().optional(),
  uses: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
  "continue-on-error": z.boolean().optional(),
  "timeout-minutes": z.number().optional(),
});

export type StepOfVerifyWorkflow = z.infer<typeof StepSchema>;

const JobSchema = z.object({
  name: z.string().optional(),
  needs: z.unknown().optional(),
  if: z.string().optional(),
  outputs: z.record(z.string(), z.string()).optional(),
  strategy: z
    .looseObject({ "fail-fast": z.boolean().optional(), matrix: z.record(z.string(), z.array(z.unknown())) })
    .optional(),
  "continue-on-error": z.boolean().optional(),
  "timeout-minutes": z.number().optional(),
  steps: z.array(StepSchema),
});

export const { env: variablesOfEveryJob, jobs } = z
  .object({ env: z.record(z.string(), z.unknown()), jobs: z.record(z.string(), JobSchema) })
  .parse(parse(readFileSync(join(REPOSITORY_ROOT, WORKFLOW_PATH), "utf8")));

export function jobNamed(key: string): z.infer<typeof JobSchema> {
  const job = jobs[key];
  if (job === undefined) throw new Error(`The workflow has no job ${key}.`);
  return job;
}
