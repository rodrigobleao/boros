import { describeRemoteChecks, type RanCheck } from "@boros/application/testing";
import { CommitIdSchema } from "@boros/kernel";
import { afterEach } from "vitest";
import { GitHubChecks } from "./checks.ts";
import type { FakeAnswer } from "./testing/fake-github.ts";
import { REPOSITORY, shopWith, stages } from "./testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

/** How GitHub says that a check ended, or that it has not. */
function runOf(id: number, check: RanCheck, suite: number) {
  const [status, conclusion] =
    check.kind === "ended-well"
      ? ["completed", "success"]
      : check.kind === "refused"
        ? ["completed", "failure"]
        : check.kind === "not-judged"
          ? ["completed", "cancelled"]
          : ["in_progress", null];
  return {
    id,
    name: check.name,
    status,
    conclusion,
    html_url: `https://github.com/${REPOSITORY}/runs/${id}`,
    check_suite: { id: suite },
  };
}

type ListedRun = { readonly id: number; check: RanCheck; readonly suite: number };

function endChecksThatRefuseLater(listed: readonly ListedRun[]): void {
  for (const run of listed) {
    if (run.check.kind === "refuses-later") run.check = { ...run.check, kind: "refused" };
  }
}

const BRANCH_SUITE = 1;
const TRUNK_SUITE = 2;
const SUITES = [
  { id: BRANCH_SUITE, head_branch: "boros/checks/books", status: "completed" },
  { id: TRUNK_SUITE, head_branch: "main", status: "completed" },
];

const RERUN = new RegExp(`^/repos/${REPOSITORY}/actions/jobs/(\\d+)/rerun$`);

describeRemoteChecks("the checks that GitHub runs on a commit", async () => {
  const { github, helper } = await stage.open();
  const answers = new Map<string, FakeAnswer>();
  const listings = new Map<string, ListedRun[]>();
  // The list that each run is part of, and the check that it ran: a job that is run again joins its list.
  const jobs = new Map<number, { listed: ListedRun[]; check: RanCheck; suite: number }>();
  let runs = 0;
  const ran = (listed: ListedRun[], check: RanCheck, suite: number) => {
    runs += 1;
    jobs.set(runs, { listed, check, suite });
    listed.push({ id: runs, check, suite });
    return runs;
  };
  github.answer = (call) => {
    const listed = listings.get(call.path);
    if (listed) {
      const check_runs = listed.map(({ id, check, suite }) => runOf(id, check, suite));
      endChecksThatRefuseLater(listed);
      return { status: 200, body: { check_runs } };
    }
    const job = jobs.get(Number(RERUN.exec(call.path)?.[1]));
    if (call.method !== "POST" || !job) return answers.get(call.path);
    ran(job.listed, job.check, job.suite);
    return { status: 201, body: {} };
  };
  // A clock that each wait moves by as long as it says, so that no case waits at all.
  let clock = 1_000_000;
  let commits = 0;
  const commitWith = (checks: readonly RanCheck[], suite: number) => {
    commits += 1;
    const commit = CommitIdSchema.parse(commits.toString(16).padStart(40, "0"));
    const listed: ListedRun[] = [];
    for (const check of checks) {
      const id = ran(listed, check, suite);
      if (check.kind !== "refused" && check.kind !== "refuses-later") continue;
      answers.set(`/repos/${REPOSITORY}/actions/jobs/${id}/logs`, {
        status: 302,
        headers: { location: `/blob/${id}` },
      });
      answers.set(`/blob/${id}`, { status: 200, body: `${check.why}\n` });
    }
    const about = `/repos/${REPOSITORY}/commits/${commit}`;
    listings.set(`${about}/check-runs?per_page=100&filter=all`, listed);
    answers.set(`${about}/check-suites?per_page=100`, { status: 200, body: { check_suites: SUITES } });
    return commit;
  };
  return {
    checks: new GitHubChecks({
      api: github.url,
      timeoutMs: 300,
      now: () => clock,
      pause: async (ms) => {
        clock += ms;
      },
    }),
    project: shopWith(helper.program, { checks: { repository: REPOSITORY, timeoutMinutes: 10 } }),
    commit: (checks) => commitWith(checks, BRANCH_SUITE),
    earlierRun: { address: "https://github.com/acme/shop/actions/runs/41", number: 41 },
    trunkThatRan: (checks) => commitWith(checks, TRUNK_SUITE),
    trunkThatStood: (checks) =>
      commitWith([...checks, { kind: "ended-well", name: "stands on run 41" }], TRUNK_SUITE),
    startedOver: () => github.calls.filter((call) => call.method !== "GET").length,
  };
});
