import type { FakeAnswer, FakeCall } from "./fake-github.ts";

export const SUITE_OF_THE_TRUNK = { id: 1 };
export const SUITE_OF_A_BRANCH = { id: 2 };

const CHECK_SUITES = [
  { ...SUITE_OF_THE_TRUNK, head_branch: "main", status: "completed" },
  { ...SUITE_OF_A_BRANCH, head_branch: "boros/checks/books", status: "completed" },
];

const LISTED = /^\/repos\/([^/]+\/[^/]+)\/commits\/([0-9a-f]{40})\/check-(runs|suites)\?/;

export function answerChecksOf(
  repository: string,
  runsOf: (commit: string) => readonly object[],
): (call: FakeCall) => FakeAnswer | undefined {
  return (call) => {
    const [, asked, commit = "", list] = LISTED.exec(call.path) ?? [];
    if (asked !== repository) return undefined;
    if (list === "suites") return { status: 200, body: { check_suites: CHECK_SUITES } };
    const check_runs = runsOf(commit).map((run, index) => ({
      id: index + 1,
      status: "completed",
      check_suite: SUITE_OF_THE_TRUNK,
      ...run,
    }));
    return { status: 200, body: { check_runs } };
  };
}
