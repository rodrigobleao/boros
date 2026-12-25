import {
  type Answer,
  changedPathsOutsideStep,
  type Effect,
  MAX_CHANGED_PATH_CHARS,
  MAX_NAMED_OUTSIDE_PATHS,
  type Outside,
} from "@boros/kernel";
import { madeBy } from "./history.ts";
import type { Application, PendingEffect } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";

type SealEffect = Extract<Effect, { kind: "SealStep" }>;

function countAndNameOutsidePaths(outside: readonly string[]): Outside {
  const nameable = outside.filter((path) => path.length <= MAX_CHANGED_PATH_CHARS);
  return { count: outside.length, paths: nameable.slice(0, MAX_NAMED_OUTSIDE_PATHS) };
}

export async function carryOutSeal(
  app: Pick<Application, "store" | "workspaces" | "policy">,
  project: ProjectConfig,
  { stream }: PendingEffect,
  { ask, step, attempt, title, expectedPaths }: SealEffect,
): Promise<Answer> {
  const by = await app.store.transaction(async (tx) => madeBy(await tx.eventsOf(stream), step));
  const label = { ask, step, attempt, title, madeBy: by };
  const commit = await app.workspaces.seal(project, stream, label);
  if (expectedPaths === undefined) return { type: "ReportSeal", commit };
  const changed = await app.workspaces.pathsChangedByStep(project, stream, step);
  const outside = changedPathsOutsideStep(expectedPaths, changed, app.policy.risk);
  return { type: "ReportSeal", commit, outside: countAndNameOutsidePaths(outside) };
}
