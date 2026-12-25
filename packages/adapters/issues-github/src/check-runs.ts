import { clipTo } from "@boros/application";
import { type CommitId, MAX_GATE_NAME_CHARS } from "@boros/kernel";
import { z } from "zod";
import type { LogReading } from "./log-tail.ts";
import { logOf } from "./logs.ts";
import type { Reach } from "./rest.ts";

/** The most checks of one commit that are read: the most GitHub gives at a time. */
const MAX_CHECKS = 100;

/** The ways a check ends that do not refuse the work. */
const PASSING: ReadonlySet<Run["conclusion"]> = new Set(["success", "neutral", "skipped"]);

/**
 * The ways a check ends that say nothing of the work: the forge ended it, or never ran it. The
 * work is not refused for them: the forge is asked to run the check again.
 */
const NOT_JUDGED: ReadonlySet<Run["conclusion"]> = new Set(["cancelled", "startup_failure", "stale"]);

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

export type NewestRuns = {
  readonly newest: readonly Run[];
  readonly failed: readonly Run[];
  readonly dropped: readonly Run[];
};

export function pathOfCheckRuns(repository: string, commit: CommitId): string {
  // Every run of each check and not only its newest: how many there are is how many times it was run.
  return `/repos/${repository}/commits/${commit}/check-runs?per_page=${MAX_CHECKS}&filter=all`;
}

export function parseCheckRuns(answered: unknown): Run[] {
  return RunsSchema.parse(answered).check_runs;
}

/** The last check of each name: a check that was run again answers for the earlier ones. */
function newestRunOfEachCheck(runs: readonly Run[]): Run[] {
  const byName = new Map<string, Run>();
  // GitHub numbers the runs as it makes them, so the one that comes last by number is the newest.
  for (const run of [...runs].sort((one, other) => one.id - other.id)) byName.set(run.name, run);
  return [...byName.values()].sort((one, other) => one.name.localeCompare(other.name));
}

/**
 * The name that a check has as a gate: its own when a gate name holds it, and otherwise its start,
 * with a mark where it was cut. A job of a matrix has a name longer than that, and a name that the
 * log of a stream does not hold could never be read again. The detail says the name whole.
 */
export function gateNameOfRun(run: Run): string {
  return clipTo(run.name, MAX_GATE_NAME_CHARS);
}

function hasEndedWithoutPassing(run: Run): boolean {
  return run.status === "completed" && !PASSING.has(run.conclusion);
}

function wasDroppedByForge(run: Run): boolean {
  return NOT_JUDGED.has(run.conclusion);
}

export function sortNewestRuns(every: readonly Run[]): NewestRuns {
  const newest = newestRunOfEachCheck(every);
  const unpassed = newest.filter(hasEndedWithoutPassing);
  return {
    newest,
    failed: unpassed.filter((run) => !wasDroppedByForge(run)),
    dropped: unpassed.filter(wasDroppedByForge),
  };
}

async function readRefusalOfRun(
  { reach, repository }: RepositoryAtGitHub,
  run: Run,
): Promise<RefusingRun | undefined> {
  const log = await logOf(reach, repository, run.id);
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
