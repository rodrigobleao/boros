import { clipTo } from "@boros/application";
import { type CommitId, MAX_GATE_NAME_CHARS } from "@boros/kernel";
import { z } from "zod";
import type { LogReading } from "./log-tail.ts";
import { fetchLogOfActionsJob } from "./logs.ts";
import type { Reach } from "./rest.ts";

const MAX_CHECK_RUNS_GITHUB_GIVES_AT_ONCE = 100;

const CONCLUSIONS_THAT_REFUSE_NOTHING: ReadonlySet<Run["conclusion"]> = new Set([
  "success",
  "neutral",
  "skipped",
]);

const CONCLUSIONS_THAT_JUDGED_NOTHING: ReadonlySet<Run["conclusion"]> = new Set([
  "cancelled",
  "startup_failure",
  "stale",
]);

const SKIPPED_RUN_WEIGHT = 0;
const ENDED_RUN_WEIGHT = 1;
const UNFINISHED_RUN_WEIGHT = 2;
const REFUSING_RUN_WEIGHT = 3;

const RunSchema = z.object({
  id: z.number().int(),
  name: z.string().min(1),
  status: z.string(),
  conclusion: z.string().nullable(),
  html_url: z.string().nullish(),
});
export type Run = z.infer<typeof RunSchema>;
const RunsSchema = z.object({ check_runs: z.array(RunSchema) });

export type RepositoryAtGitHub = { readonly reach: Reach; readonly repository: string };

export type RefusingRun = { readonly run: Run; readonly log: LogReading };

export type AnsweringRuns = {
  readonly answering: readonly Run[];
  readonly failed: readonly Run[];
  readonly dropped: readonly Run[];
};

export function pathOfCheckRuns(repository: string, commit: CommitId): string {
  // why: every run of each check is listed and not only its newest, since how many refused is how many times it refused; held by "counts among the refusing runs of a check only when it ran out of time, also while another check goes on"
  return `/repos/${repository}/commits/${commit}/check-runs?per_page=${MAX_CHECK_RUNS_GITHUB_GIVES_AT_ONCE}&filter=all`;
}

export function parseCheckRuns(answered: unknown): Run[] {
  return RunsSchema.parse(answered).check_runs;
}

function weightOfRun(run: Run): number {
  if (run.status !== "completed") return UNFINISHED_RUN_WEIGHT;
  if (run.conclusion === "skipped") return SKIPPED_RUN_WEIGHT;
  return CONCLUSIONS_THAT_REFUSE_NOTHING.has(run.conclusion) ||
    CONCLUSIONS_THAT_JUDGED_NOTHING.has(run.conclusion)
    ? ENDED_RUN_WEIGHT
    : REFUSING_RUN_WEIGHT;
}

function weightOfRunThatRan(run: Run): number {
  return run.conclusion === "skipped" ? SKIPPED_RUN_WEIGHT : ENDED_RUN_WEIGHT;
}

function runOfEachCheckByWeight(runs: readonly Run[], weightOf: (run: Run) => number): Run[] {
  const byName = new Map<string, Run>();
  // why: GitHub numbers the runs as it makes them, so the last by number is the newest, whatever order it lists them in; held by "is answered by the newest of the runs that refused the work, in whatever order GitHub lists them"
  for (const run of [...runs].sort((one, other) => one.id - other.id)) {
    const kept = byName.get(run.name);
    if (!kept || weightOf(run) >= weightOf(kept)) byName.set(run.name, run);
  }
  return [...byName.values()].sort((one, other) => one.name.localeCompare(other.name));
}

export function gateNameOfRun(run: Run): string {
  return clipTo(run.name, MAX_GATE_NAME_CHARS);
}

function hasEndedWithoutPassing(run: Run): boolean {
  return run.status === "completed" && !CONCLUSIONS_THAT_REFUSE_NOTHING.has(run.conclusion);
}

function wasDroppedByForge(run: Run): boolean {
  return CONCLUSIONS_THAT_JUDGED_NOTHING.has(run.conclusion);
}

function certainChecksFirst(runs: readonly Run[], certain: readonly string[]): Run[] {
  const isCertain = (run: Run) => certain.includes(gateNameOfRun(run));
  return [...runs.filter(isCertain), ...runs.filter((run) => !isCertain(run))];
}

export function sortAnsweringRuns(every: readonly Run[], certain: readonly string[]): AnsweringRuns {
  return sortRunsOfChecks(runOfEachCheckByWeight(every, weightOfRun), certain);
}

export function sortNewestUnskippedRuns(every: readonly Run[], certain: readonly string[]): AnsweringRuns {
  return sortRunsOfChecks(runOfEachCheckByWeight(every, weightOfRunThatRan), certain);
}

function sortRunsOfChecks(answering: readonly Run[], certain: readonly string[]): AnsweringRuns {
  const unpassed = answering.filter(hasEndedWithoutPassing);
  return {
    answering,
    failed: certainChecksFirst(
      unpassed.filter((run) => !wasDroppedByForge(run)),
      certain,
    ),
    dropped: unpassed.filter(wasDroppedByForge),
  };
}

async function readRefusalOfRun(
  { reach, repository }: RepositoryAtGitHub,
  run: Run,
): Promise<RefusingRun | undefined> {
  const log = await fetchLogOfActionsJob(reach, repository, run.id);
  const refused = wasDroppedByForge(run) ? log.ranOutOfTime : !log.couldTellNothing;
  return refused ? { run, log } : undefined;
}

export async function findFirstRefusingRun(
  source: RepositoryAtGitHub,
  unpassed: readonly Run[],
): Promise<RefusingRun | undefined> {
  for (const run of unpassed) {
    const refusal = await readRefusalOfRun(source, run);
    if (refusal) return refusal;
  }
  return undefined;
}

export async function countRefusingRuns(source: RepositoryAtGitHub, runs: readonly Run[]): Promise<number> {
  let refusing = 0;
  for (const run of runs.filter(hasEndedWithoutPassing)) {
    if (await readRefusalOfRun(source, run)) refusing += 1;
  }
  return refusing;
}
