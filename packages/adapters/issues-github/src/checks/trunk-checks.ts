import { type CommitId, type Place, PlaceSchema } from "@boros/kernel";
import { z } from "zod";
import { GITHUB_HOST, PAGE_SIZE, STANDS_ON_RUN_WORDS } from "../constants.ts";
import { call, type Reach } from "../shared/rest.ts";
import { fetchEveryRunOfCommit, type Run } from "./check-runs.ts";
import { isPastTimeToListChecks, type TimesOfChecks } from "./check-times.ts";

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

async function fetchSuitesOfCommit(
  reach: Reach,
  repository: string,
  commit: CommitId,
  branch: string | undefined,
): Promise<Suite[]> {
  const path = `/repos/${repository}/commits/${commit}/check-suites?per_page=${PAGE_SIZE}`;
  const { check_suites } = SuitesSchema.parse(await call(reach, "GET", path));
  return check_suites.filter((suite) => branch === undefined || suite.head_branch === branch);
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

function answeringChecksOfCandidate(listed: readonly Run[], suites: readonly Suite[]): AnsweringChecks {
  return { every: listed, inUnendedRun: runInUnendedSuite(listed, suites) };
}

function answeringChecksOfTrunk(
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

type QuestionOfListing = {
  readonly reach: Reach;
  readonly asked: TimesOfChecks & { readonly repository: string };
  readonly commit: CommitId;
  readonly waitedMs: number;
  readonly trunkBranch: string | undefined;
};

export async function fetchAnsweringChecks({
  reach,
  asked,
  commit,
  waitedMs,
  trunkBranch,
}: QuestionOfListing): Promise<AnsweringChecks> {
  // why: the last checks of a run that ends between the two calls would be missed; held by "is refused by a check that was listed while boros asked whether the run had ended"
  const suites = await fetchSuitesOfCommit(reach, asked.repository, commit, trunkBranch);
  const listed = await fetchEveryRunOfCommit(reach, asked.repository, commit);
  if (trunkBranch === undefined) return answeringChecksOfCandidate(listed, suites);
  const ofTrunk = answeringChecksOfTrunk(listed, suites, asked.repository);
  return ofTrunk ?? { every: isPastTimeToListChecks(waitedMs, asked) ? listed : [] };
}
