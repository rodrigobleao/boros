import type { ScheduleAskedAbout, ScheduledCheck } from "@boros/application";
import { clipTo } from "@boros/application";
import { type Instant, InstantSchema, MAX_GATE_NAME_CHARS } from "@boros/kernel";
import { z } from "zod";
import { MAX_PAGES, PAGE_SIZE } from "../constants.ts";
import { listOf, type Reach } from "../shared/rest.ts";
import { PASSING } from "./answering-runs.ts";
import { NOT_JUDGED } from "./refusal-outcome.ts";

const NO_MACHINE_ID = 0;

const WorkflowRunsSchema = z
  .object({
    workflow_runs: z.array(
      z.object({ id: z.number(), workflow_id: z.number(), created_at: z.iso.datetime() }),
    ),
  })
  .transform(({ workflow_runs }) => workflow_runs);

const JobSchema = z.object({
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  runner_id: z.number().nullish(),
});
type Job = z.infer<typeof JobSchema>;
const JobsSchema = z.object({ jobs: z.array(JobSchema) }).transform(({ jobs }) => jobs);

type ScheduleAtGitHub = ScheduleAskedAbout & { readonly repository: string; readonly branch: string };

type ChecksHeard = {
  readonly ended: Map<string, ScheduledCheck>;
  readonly goingOn: Map<string, ScheduledCheck>;
};

function writeInstantWithoutMilliseconds(instant: Instant): string {
  return new Date(instant).toISOString().replace(/\.\d+/, "");
}

function wasGivenNoMachine({ runner_id }: Job): boolean {
  return runner_id === null || runner_id === NO_MACHINE_ID;
}

const hasJobEnded = ({ status }: Job): boolean => status === "completed";

function tellWhatJobSays(job: Job, name: string): ScheduledCheck {
  if (PASSING.has(job.conclusion)) return { kind: "passed", name };
  if (wasGivenNoMachine(job)) return { kind: "did_not_run", name, why: "no_machine" };
  if (!hasJobEnded(job)) return { kind: "not_ended", name };
  if (NOT_JUDGED.has(job.conclusion)) return { kind: "did_not_run", name, why: "cancelled" };
  return { kind: "refused", name };
}

async function listRunsNewestFirst(reach: Reach, { repository, branch, since, until }: ScheduleAtGitHub) {
  const created = `${writeInstantWithoutMilliseconds(since)}..${writeInstantWithoutMilliseconds(until)}`;
  const filters = { event: "schedule", branch, created };
  const paging = { ...reach, pageSize: PAGE_SIZE, maxPages: MAX_PAGES };
  const listed = await listOf(paging, `/repos/${repository}/actions/runs`, filters, WorkflowRunsSchema);
  const startedAt = (run: (typeof listed)[number]) => InstantSchema.parse(Date.parse(run.created_at));
  return listed.sort((one, other) => startedAt(other) - startedAt(one) || other.id - one.id);
}

function findJobNamed(jobs: readonly Job[], name: string): Job | undefined {
  return jobs.find((job) => clipTo(job.name, MAX_GATE_NAME_CHARS) === name);
}

function hearChecksFromJobs(heard: ChecksHeard, sought: readonly string[], jobs: readonly Job[]): void {
  for (const name of sought) {
    const job = findJobNamed(jobs, name);
    if (job === undefined || job.conclusion === "skipped") continue;
    const alike = hasJobEnded(job) ? heard.ended : heard.goingOn;
    if (!alike.has(name)) alike.set(name, tellWhatJobSays(job, name));
  }
}

function fetchJobsOfRun(reach: Reach, repository: string, run: number): Promise<Job[]> {
  const paging = { ...reach, pageSize: PAGE_SIZE, maxPages: MAX_PAGES };
  return listOf(paging, `/repos/${repository}/actions/runs/${run}/jobs`, {}, JobsSchema);
}

export async function fetchScheduledChecks(reach: Reach, asked: ScheduleAtGitHub): Promise<ScheduledCheck[]> {
  const heard: ChecksHeard = { ended: new Map(), goingOn: new Map() };
  const workflowsOfOtherChecks = new Set<number>();
  for (const { id, workflow_id } of await listRunsNewestFirst(reach, asked)) {
    const sought = asked.names.filter((name) => !heard.ended.has(name));
    if (sought.length === 0) break;
    // why: each run costs a call, and a check that runs each hour would cost hundreds; held by "asks once for the jobs of a workflow that holds no check that is sought"
    if (workflowsOfOtherChecks.has(workflow_id)) continue;
    const jobs = await fetchJobsOfRun(reach, asked.repository, id);
    const holdsNone = !sought.some((name) => findJobNamed(jobs, name));
    if (jobs.length > 0 && holdsNone) workflowsOfOtherChecks.add(workflow_id);
    hearChecksFromJobs(heard, sought, jobs);
  }
  return asked.names.map(
    (name) => heard.ended.get(name) ?? heard.goingOn.get(name) ?? { kind: "not_found", name },
  );
}
