import type { CommitId } from "@boros/kernel";
import { z } from "zod";
import { PAGE_SIZE } from "../constants.ts";
import { call, type Reach } from "../shared/rest.ts";

const RunSchema = z.object({
  id: z.number().int(),
  name: z.string().min(1),
  status: z.string(),
  conclusion: z.string().nullable(),
  started_at: z.iso.datetime().nullish(),
  html_url: z.string().nullish(),
  check_suite: z.object({ id: z.number() }).nullish(),
});
export type Run = z.infer<typeof RunSchema>;
const RunsSchema = z.object({ check_runs: z.array(RunSchema) });

export async function fetchEveryRunOfCommit(
  reach: Reach,
  repository: string,
  commit: CommitId,
): Promise<Run[]> {
  // why: how many runs of a check are listed is how many times it was run; held by "is counted from the runs that GitHub lists, so a boros that starts again asks for no run too many"
  const path = `/repos/${repository}/commits/${commit}/check-runs?per_page=${PAGE_SIZE}&filter=all`;
  return RunsSchema.parse(await call(reach, "GET", path)).check_runs;
}
