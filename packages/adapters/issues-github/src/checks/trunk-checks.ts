import { type CommitId, type Place, PlaceSchema } from "@boros/kernel";
import { z } from "zod";
import { GITHUB_HOST, PAGE_SIZE, STANDS_ON_RUN_WORDS } from "../constants.ts";
import { call, type Reach } from "../shared/rest.ts";
import type { Run } from "./check-runs.ts";

const SuitesSchema = z.object({
  check_suites: z.array(
    z.object({ id: z.number(), head_branch: z.string().nullable(), status: z.string().nullable() }),
  ),
});
type Suite = z.infer<typeof SuitesSchema>["check_suites"][number];

export type AnsweringChecks = {
  readonly every: readonly Run[];
  readonly inUnendedRun?: Run | undefined;
  readonly standsOn?: Place | undefined;
};

const NAME_OF_STANDING_CHECK = new RegExp(`^${STANDS_ON_RUN_WORDS} ([1-9]\\d*)$`);

export async function fetchSuitesOfBranch(
  reach: Reach,
  repository: string,
  commit: CommitId,
  branch: string,
): Promise<Suite[]> {
  const path = `/repos/${repository}/commits/${commit}/check-suites?per_page=${PAGE_SIZE}`;
  const { check_suites } = SuitesSchema.parse(await call(reach, "GET", path));
  return check_suites.filter((suite) => suite.head_branch === branch);
}

function runsInSuites(runs: readonly Run[], suites: readonly Suite[]): Run[] {
  return runs.filter((run) => suites.some((suite) => suite.id === run.check_suite?.id));
}

function runInUnendedSuite(runs: readonly Run[], suites: readonly Suite[]): Run | undefined {
  const [first] = runsInSuites(
    runs,
    suites.filter((suite) => suite.status !== "completed"),
  );
  return first;
}

function placeOfEarlierRun(runs: readonly Run[], repository: string): Place | undefined {
  for (const run of runs) {
    const digits = NAME_OF_STANDING_CHECK.exec(run.name)?.[1];
    if (digits === undefined || run.conclusion !== "success") continue;
    const address = `https://${GITHUB_HOST}/${repository}/actions/runs/${digits}`;
    const place = PlaceSchema.safeParse({ address, number: Number(digits) });
    if (place.success) return place.data;
  }
  return undefined;
}

export function answeringChecksOfTrunk(
  listed: readonly Run[],
  suites: readonly Suite[],
  repository: string,
): AnsweringChecks | undefined {
  const every = runsInSuites(listed, suites);
  if (every.length === 0) return undefined;
  return {
    every,
    inUnendedRun: runInUnendedSuite(every, suites),
    standsOn: placeOfEarlierRun(every, repository),
  };
}
