import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { WORKFLOW_PATH } from "./workflows.ts";

export const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..", "..", "..", "..");

const JobSchema = z.object({
  name: z.string().optional(),
  needs: z.unknown().optional(),
  if: z.string().optional(),
  outputs: z.record(z.string(), z.string()).optional(),
  steps: z.array(
    z.object({
      id: z.string().optional(),
      env: z.record(z.string(), z.unknown()).optional(),
      run: z.string().optional(),
    }),
  ),
});

export const { jobs } = z
  .object({ jobs: z.record(z.string(), JobSchema) })
  .parse(parse(readFileSync(join(REPOSITORY_ROOT, WORKFLOW_PATH), "utf8")));

export function jobNamed(key: string): z.infer<typeof JobSchema> {
  const job = jobs[key];
  if (job === undefined) throw new Error(`The workflow has no job ${key}.`);
  return job;
}
