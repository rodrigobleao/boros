import {
  type Answer,
  changedPathsOutsideStep,
  type Effect,
  MAX_CHANGED_PATH_CHARS,
  MAX_NAMED_OUTSIDE_PATHS,
  type Outside,
  type StreamState,
} from "@boros/kernel";
import { intentOfRequest, stateOf } from "../log/history.ts";
import { areStepsInOneCommit } from "../log/steps-in-one-commit.ts";
import { madeBy } from "../log/who-ran.ts";
import type { Application, PendingEffect, StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { commitLinesAskedIn } from "./commit-lines.ts";

type SealEffect = Extract<Effect, { kind: "SealStep" }>;
type SealReport = Extract<Answer, { type: "ReportSeal" }>;

function countAndNameOutsidePaths(outside: readonly string[]): Outside {
  const nameable = outside.filter((path) => path.length <= MAX_CHANGED_PATH_CHARS);
  return { count: outside.length, paths: nameable.slice(0, MAX_NAMED_OUTSIDE_PATHS) };
}

type WhatStateMayTell = {
  readonly status: StreamState["status"];
  readonly outsideOfSteps?: readonly (Outside | undefined)[];
};

function listPathsToldOfOtherSteps(history: readonly StoredEvent[], step: number): readonly string[] {
  if (!areStepsInOneCommit(history)) return [];
  const { outsideOfSteps = [] }: WhatStateMayTell = stateOf(history);
  return outsideOfSteps.flatMap((outside, other) =>
    other === step || outside === undefined ? [] : outside.paths,
  );
}

export async function carryOutSeal(
  app: Pick<Application, "store" | "workspaces" | "policy">,
  project: ProjectConfig,
  { stream }: PendingEffect,
  { ask, step, attempt, title, expectedPaths }: SealEffect,
): Promise<Answer> {
  const history = await app.store.transaction((tx) => tx.eventsOf(stream));
  const saidByLog = {
    madeBy: madeBy(history, step),
    issueReferencesAskedByIntent: commitLinesAskedIn(intentOfRequest(history)),
  };
  const label = { ask, step, attempt, title, ...saidByLog };
  const commit = await app.workspaces.seal(project, stream, label);
  const sealed: SealReport = { type: "ReportSeal", commit, ...(project.checks ? { checksNext: true } : {}) };
  if (expectedPaths === undefined) return sealed;
  const changed = await app.workspaces.pathsChangedBySeal(project, stream, ask);
  const toldAlready = new Set(listPathsToldOfOtherSteps(history, step));
  const outside = changedPathsOutsideStep(expectedPaths, changed, app.policy.risk);
  return { ...sealed, outside: countAndNameOutsidePaths(outside.filter((path) => !toldAlready.has(path))) };
}
