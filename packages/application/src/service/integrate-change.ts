import type { Effect, IntegrationOutcome } from "@boros/kernel";
import { answerBeforeLastGates } from "../gates/carry-out-entry-gates.ts";
import { recordChangeAndKeepPlace } from "../merge/change-record.ts";
import type { RoundOwed } from "../merge/way-onto-trunk.ts";
import type { Application, PendingEffect } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";

type IntegrateEffect = Extract<Effect, { kind: "Integrate" }>;

const ROUND_OWED: RoundOwed = { kind: "round_owed" };

function isBatchKeptForProject(
  { store }: Pick<Application, "store">,
  { origin }: PendingEffect,
): Promise<boolean> {
  return store.transaction(async (tx) => (await tx.knownOfEntryBatchIn(origin)) !== undefined);
}

export async function integrateChange(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  { head, roundOwed }: IntegrateEffect,
): Promise<IntegrationOutcome> {
  const { workspaces } = app;
  const { stream, origin } = pending;
  const owed = roundOwed && project.checks ? ROUND_OWED : undefined;
  if (owed && !(await workspaces.hasFilesPassedByRemoteChecks(project, stream, head)))
    return workspaces.integrate(project, stream, head, owed);
  const beforeEntry = await answerBeforeLastGates(app, project, stream, head);
  if (beforeEntry) return beforeEntry;
  await recordChangeAndKeepPlace(app, project, { stream, origin, head, isTakenToRemote: true });
  // why: what a stream waited for may have been answered by the pass of a batch that was undone since, which judged other files; held by "leaves one that is then alone a round of its own, since nothing judged its files"
  const isPassOfOwnFilesAsked = project.checks !== undefined && (await isBatchKeptForProject(app, pending));
  return workspaces.integrate(project, stream, head, isPassOfOwnFilesAsked ? ROUND_OWED : owed);
}
