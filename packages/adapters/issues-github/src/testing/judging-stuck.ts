import type { JobsOfCommit } from "@boros/application";
import type { FakeAnswer } from "./fake-github.ts";
import { COMMIT, checksOf, type Run, run, type Said } from "./judging.ts";
import { playStageOfChecks } from "./played-stage.ts";

export const NOT_JUDGED = `The checks at the remote did not judge the commit ${COMMIT}:`;
export const STUCK = "was stuck: it waited for a machine that did not come.";

export const queued = (name: string, id: number) => run(name, "queued", null, id);
export const going = (name: string, id: number) => run(name, "in_progress", null, id);
export const passed = (name: string, id: number) => run(name, "completed", "success", id);
export const cancelled = (name: string, id: number) => run(name, "completed", "cancelled", id);
export const inSuite = (id: number, listed: Run): Run => ({ ...listed, check_suite: { id } });

export const callEveryWaitingJobStuck = (jobs: JobsOfCommit) =>
  jobs.kind === "job_waits" ? jobs.waiting.map(({ id }) => id) : [];
export const callStuck =
  (...ids: number[]) =>
  () =>
    ids.map(String);

export function judgeCalling(
  findStuckJobs: ((jobs: JobsOfCommit) => readonly string[]) | undefined,
  rounds: readonly Run[][],
  said: Said = {},
  more: Record<string, FakeAnswer> = {},
  isGivenUp: () => boolean = () => false,
) {
  const stage = playStageOfChecks();
  const { checks, project, waits, changed } = checksOf(stage, rounds, more, said);
  const told: JobsOfCommit[] = [];
  const find =
    findStuckJobs &&
    ((jobs: JobsOfCommit) => {
      told.push(jobs);
      return findStuckJobs(jobs);
    });
  const judging = checks.judge(project, COMMIT, isGivenUp, undefined, find);
  return { judging, told, waits, changed, checks, project };
}

export const waitsAlone = (name: string, id: number, running = 0) => ({
  kind: "job_waits",
  waiting: [{ id: String(id), name }],
  running,
});
