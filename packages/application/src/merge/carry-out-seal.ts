import {
  type Answer,
  changedPathsOutsideStep,
  type Effect,
  MAX_CHANGED_PATH_CHARS,
  MAX_NAMED_OUTSIDE_PATHS,
  type Outside,
} from "@boros/kernel";
import { intentOfRequest } from "../log/history.ts";
import { madeBy } from "../log/who-ran.ts";
import type { Application, PendingEffect } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { commitLinesAskedIn } from "./commit-lines.ts";

type SealEffect = Extract<Effect, { kind: "SealStep" }>;
type SealReport = Extract<Answer, { type: "ReportSeal" }>;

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
  const saidByLog = await app.store.transaction(async (tx) => {
    const history = await tx.eventsOf(stream);
    return {
      madeBy: madeBy(history, step),
      issueReferencesAskedByIntent: commitLinesAskedIn(intentOfRequest(history)),
    };
  });
  const label = { ask, step, attempt, title, ...saidByLog };
  const commit = await app.workspaces.seal(project, stream, label);
  const sealed: SealReport = { type: "ReportSeal", commit, ...(project.checks ? { checksNext: true } : {}) };
  if (expectedPaths === undefined) return sealed;
  const changed = await app.workspaces.pathsChangedBySeal(project, stream, ask);
  const outside = changedPathsOutsideStep(expectedPaths, changed, app.policy.risk);
  return { ...sealed, outside: countAndNameOutsidePaths(outside) };
}
