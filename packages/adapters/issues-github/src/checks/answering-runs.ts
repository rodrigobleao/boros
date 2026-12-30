import type { Run } from "./check-runs.ts";

export const PASSING: ReadonlySet<string | null> = new Set(["success", "neutral", "skipped"]);

export const CANCELLED_CONCLUSION = "cancelled";

export const NOT_JUDGED: ReadonlySet<string | null> = new Set([
  CANCELLED_CONCLUSION,
  "startup_failure",
  "stale",
]);

const SKIPPED_RUN_WEIGHT = 0;
const ENDED_RUN_WEIGHT = 1;
const UNFINISHED_RUN_WEIGHT = 2;
const REFUSING_RUN_WEIGHT = 3;

function weightOfRun(run: Run): number {
  if (run.status !== "completed") return UNFINISHED_RUN_WEIGHT;
  if (run.conclusion === "skipped") return SKIPPED_RUN_WEIGHT;
  return PASSING.has(run.conclusion) || NOT_JUDGED.has(run.conclusion)
    ? ENDED_RUN_WEIGHT
    : REFUSING_RUN_WEIGHT;
}

export function answeringRunOfEachCheck(runs: readonly Run[]): Run[] {
  const byName = new Map<string, Run>();
  for (const run of [...runs].sort((one, other) => one.id - other.id)) {
    const kept = byName.get(run.name);
    if (!kept || weightOfRun(run) >= weightOfRun(kept)) byName.set(run.name, run);
  }
  return [...byName.values()].sort((one, other) => one.name.localeCompare(other.name));
}
