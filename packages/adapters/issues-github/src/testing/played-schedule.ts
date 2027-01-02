import type { RanOnSchedule } from "@boros/application/testing";
import type { FakeAnswer } from "./fake-github.ts";
import { REPOSITORY } from "./shop.ts";

const RUNS = `/repos/${REPOSITORY}/actions/runs`;
const JOBS_OF_RUN = new RegExp(`^${RUNS}/(\\d+)/jobs$`);
const MACHINE = 7;
const TRUNK = "main";

type JobAtGitHub = {
  readonly status: string;
  readonly conclusion: string | null;
  readonly runner_id: number | null;
};

const JOB_BY_KIND: Readonly<Record<RanOnSchedule["kind"], JobAtGitHub>> = {
  "ended-well": { status: "completed", conclusion: "success", runner_id: MACHINE },
  refused: { status: "completed", conclusion: "failure", runner_id: MACHINE },
  cancelled: { status: "completed", conclusion: "cancelled", runner_id: MACHINE },
  "without-machine": { status: "completed", conclusion: "failure", runner_id: 0 },
  "waits-for-machine": { status: "queued", conclusion: null, runner_id: null },
  "runs-still": { status: "in_progress", conclusion: null, runner_id: MACHINE },
  skipped: { status: "completed", conclusion: "skipped", runner_id: null },
};

export type PlayedSchedule = {
  readonly asked: string[];
  readonly ran: (runs: readonly RanOnSchedule[]) => void;
  readonly answer: (path: string) => FakeAnswer | undefined;
};

export function playSchedule(): PlayedSchedule {
  const listed: RanOnSchedule[] = [];
  const asked: string[] = [];
  const workflowOf = (name: string) => listed.findIndex((run) => run.name === name);
  const answer = (called: string): FakeAnswer | undefined => {
    const { pathname, searchParams } = new URL(called, "https://github.test");
    const job = listed[Number(JOBS_OF_RUN.exec(pathname)?.[1])];
    if (job) {
      asked.push(pathname);
      return { status: 200, body: { jobs: [{ name: job.name, ...JOB_BY_KIND[job.kind] }] } };
    }
    if (pathname !== RUNS) return undefined;
    asked.push(decodeURIComponent(called));
    const [since = "", until = ""] = (searchParams.get("created") ?? "").split("..");
    const workflow_runs = listed
      .map(({ name, startedAt }, id) => ({
        id,
        workflow_id: workflowOf(name),
        created_at: new Date(startedAt).toISOString(),
      }))
      .filter(({ created_at }) => {
        if (searchParams.get("branch") !== TRUNK || searchParams.get("event") !== "schedule") return false;
        const at = Date.parse(created_at);
        return at >= Date.parse(since) && at <= Date.parse(until);
      });
    return { status: 200, body: { workflow_runs } };
  };
  return { asked, answer, ran: (runs) => void listed.push(...runs) };
}
