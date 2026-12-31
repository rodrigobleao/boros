import type { Effect, IntegrationOutcome, Place } from "@boros/kernel";
import { answerBeforeLastGates } from "../gates/carry-out-entry-gates.ts";
import { handleCommand, systemCommandMeta } from "../log/handle-command.ts";
import { recordChange } from "../merge/change-record.ts";
import type { RoundOwed } from "../merge/way-onto-trunk.ts";
import type { Application, PendingEffect } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";

type IntegrateEffect = Extract<Effect, { kind: "Integrate" }>;

const ROUND_OWED: RoundOwed = { kind: "round_owed" };

async function noteRecord(app: Application, pending: PendingEffect, record: Place): Promise<void> {
  const meta = systemCommandMeta(app, pending.origin);
  await app.store.transaction((tx) =>
    handleCommand(app, tx, meta, pending.stream, { type: "RecordChange", record }),
  );
}

export async function integrateChange(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  { head, roundOwed }: IntegrateEffect,
): Promise<IntegrationOutcome> {
  const { workspaces } = app;
  const { stream } = pending;
  const owed = roundOwed && project.checks ? ROUND_OWED : undefined;
  if (owed && !(await workspaces.hasFilesPassedByRemoteChecks(project, stream, head)))
    return workspaces.integrate(project, stream, head, owed);
  const beforeEntry = await answerBeforeLastGates(app, project, stream, head);
  if (beforeEntry) return beforeEntry;
  const record = await recordChange(app, project, stream, head);
  if (record) await noteRecord(app, pending, record);
  return workspaces.integrate(project, stream, head, owed);
}
