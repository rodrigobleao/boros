import { describeRemoteChecks, type RanCheck } from "@boros/application/testing";
import { CommitIdSchema, MS_PER_MINUTE } from "@boros/kernel";
import { afterEach } from "vitest";
import type { FakeAnswer } from "../../testing/fake-github.ts";
import { playSchedule } from "../../testing/played-schedule.ts";
import { REPOSITORY, shopWith, stages } from "../../testing/shop.ts";
import { GitHubChecks } from "../checks.ts";

const stage = stages();
afterEach(() => stage.close());

const TIMEOUT_MINUTES = 2;
const LATE_START_MS = 3 * MS_PER_MINUTE;
const START_TIMEOUT_MINUTES = 4;
const LATE_CHECK_LASTS_MS = MS_PER_MINUTE;

type ListedRun = { readonly id: number; check: RanCheck; readonly suite: number; readonly madeMs: number };

function stateAtGitHub({ check, madeMs }: ListedRun, nowMs: number) {
  const said = (status: string, conclusion: string | null, startedMs = madeMs) => ({
    status,
    conclusion,
    started_at: new Date(startedMs).toISOString(),
  });
  const startedMs = madeMs + LATE_START_MS;
  switch (check.kind) {
    case "ended-well":
      return said("completed", "success");
    case "refused":
      return said("completed", "failure");
    case "not-judged":
      return said("completed", "cancelled");
    case "never-starts":
    case "ends-well-when-run-again":
      return said("queued", null);
    case "starts-late":
      if (nowMs < startedMs) return said("queued", null);
      return nowMs < startedMs + LATE_CHECK_LASTS_MS
        ? said("in_progress", null, startedMs)
        : said("completed", "success", startedMs);
    case "never-ends":
    case "refuses-later":
      return said("in_progress", null);
  }
}

function listRunAsGitHubDoes(listed: ListedRun, nowMs: number) {
  const { id, check, suite } = listed;
  return {
    id,
    name: check.name,
    ...stateAtGitHub(listed, nowMs),
    html_url: `https://github.com/${REPOSITORY}/runs/${id}`,
    check_suite: { id: suite },
  };
}

function tellCheckOfNewRun(check: RanCheck): RanCheck {
  return check.kind === "ends-well-when-run-again" ? { kind: "ended-well", name: check.name } : check;
}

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

const LISTING_OF_CHECKS = /\/check-(runs|suites)\?/;
const WORDS_OF_CHECK = /\/logs$|\/annotations\?/;
const RERUN = new RegExp(`^/repos/${REPOSITORY}/actions/jobs/(\\d+)/rerun$`);

describeRemoteChecks("the checks that GitHub runs on a commit", async () => {
  const { github, helper } = await stage.open();
  const answers = new Map<string, FakeAnswer>();
  const listings = new Map<string, ListedRun[]>();
  // The list that each run is part of, and the check that it ran: a job that is run again joins its list.
  const jobs = new Map<number, { listed: ListedRun[]; check: RanCheck; suite: number }>();
  let runs = 0;
  let clock = 1_000_000;
  let readingsToFail = 0;
  let isPrintedTextWithheld = false;
  const ran = (listed: ListedRun[], check: RanCheck, suite: number) => {
    runs += 1;
    jobs.set(runs, { listed, check, suite });
    listed.push({ id: runs, check, suite, madeMs: clock });
    return runs;
  };
  const scheduled = playSchedule();
  github.answer = (call) => {
    if (readingsToFail > 0 && LISTING_OF_CHECKS.test(call.path)) {
      readingsToFail -= 1;
      return { status: 502, body: { message: "Bad gateway" } };
    }
    if (isPrintedTextWithheld && WORDS_OF_CHECK.test(call.path)) return { status: 503 };
    const ofSchedule = scheduled.answer(call.path);
    if (ofSchedule) return ofSchedule;
    const listed = listings.get(call.path);
    if (listed) {
      const check_runs = listed.map((run) => listRunAsGitHubDoes(run, clock));
      endChecksThatRefuseLater(listed);
      return { status: 200, body: { check_runs } };
    }
    const job = jobs.get(Number(RERUN.exec(call.path)?.[1]));
    if (call.method !== "POST" || !job) return answers.get(call.path);
    ran(job.listed, tellCheckOfNewRun(job.check), job.suite);
    return { status: 201, body: {} };
  };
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
    project: shopWith(helper.program, {
      checks: {
        repository: REPOSITORY,
        timeoutMinutes: TIMEOUT_MINUTES,
        startTimeoutMinutes: START_TIMEOUT_MINUTES,
      },
    }),
    commit: (checks) => commitWith(checks, BRANCH_SUITE),
    earlierRun: { address: "https://github.com/acme/shop/actions/runs/41", number: 41 },
    trunkThatRan: (checks) => commitWith(checks, TRUNK_SUITE),
    trunkThatStood: (checks) =>
      commitWith([...checks, { kind: "ended-well", name: "stands on run 41" }], TRUNK_SUITE),
    failNextReadings: (readings) => {
      readingsToFail = readings;
    },
    withholdWhatChecksPrinted: (isWithheld) => {
      isPrintedTextWithheld = isWithheld;
    },
    ranOnSchedule: scheduled.ran,
    startedOver: () => github.calls.filter((call) => call.method !== "GET").length,
  };
});
