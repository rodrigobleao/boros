import type { FakeAnswer } from "./fake-github.ts";
import { COMMIT, checksOf, RUNS, type Run, run, type Said } from "./judging.ts";
import { REPOSITORY, type Stage } from "./shop.ts";

export const SUITES = `/repos/${REPOSITORY}/commits/${COMMIT}/check-suites?per_page=100`;

export type ListedSuite = {
  readonly id: number;
  readonly head_branch: string | null;
  readonly status: string | null;
};

export const TRUNK_SUITE = 1;
export const BRANCH_SUITE = 2;

export const trunkRun = (status = "completed", id = TRUNK_SUITE): ListedSuite => ({
  id,
  head_branch: "main",
  status,
});

export const branchRun: ListedSuite = {
  id: BRANCH_SUITE,
  head_branch: "boros/checks/books",
  status: "completed",
};

export const checkIn = (suite: number, name: string, conclusion: string | null = "success", id = 1): Run => ({
  ...run(name, conclusion === null ? "in_progress" : "completed", conclusion, id),
  check_suite: { id: suite },
});

export type Moment = { readonly suites: readonly ListedSuite[]; readonly runs: readonly Run[] };

const NOTHING_LISTED: Moment = { suites: [], runs: [] };

export function trunkChecksOf(
  stage: Stage,
  moments: readonly Moment[],
  more: Record<string, FakeAnswer> = {},
  said: Said & { readonly momentLasts?: "until a wait" | "for one listing" } = {},
) {
  const made = checksOf(stage, [], more, said);
  const { github } = stage;
  const answerOther = github.answer;
  let listings = 0;
  github.answer = (call) => {
    if (call.path !== RUNS && call.path !== SUITES) return answerOther(call);
    const past = said.momentLasts === "for one listing" ? listings : made.waits.length;
    const { suites, runs } = moments[Math.min(past, moments.length - 1)] ?? NOTHING_LISTED;
    listings += 1;
    return { status: 200, body: call.path === RUNS ? { check_runs: runs } : { check_suites: suites } };
  };
  return made;
}
