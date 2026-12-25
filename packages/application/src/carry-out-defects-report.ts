import { type Answer, CommandIdSchema, type Effect, type StreamId } from "@boros/kernel";
import type { DefectsInTrunk } from "./defect-issue.ts";
import { openingOf } from "./history.ts";
import { logOf } from "./log.ts";
import {
  evidenceOfDefects,
  intentToMendDefects,
  isStreamOpenedToMendDefects,
  nameOfMendingStream,
} from "./mending-request.ts";
import type { Application, PendingEffect } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";
import { recordRequest } from "./request.ts";

type DefectsEffect = Extract<Effect, { kind: "ReportDefects" }>;

function openMendingRequestOnce(
  app: Pick<Application, "store" | "clock" | "ids" | "policy">,
  project: ProjectConfig,
  defects: DefectsInTrunk,
): Promise<StreamId> {
  const digest = app.ids.of(defects.stream);
  const stream = nameOfMendingStream(defects.stream, digest);
  const command = CommandIdSchema.parse(digest);
  const asker = { project, actor: { kind: "system" } } as const;
  const request = {
    stream,
    intent: intentToMendDefects(defects),
    evidence: evidenceOfDefects(defects),
  };
  return app.store.transaction(async (tx) => {
    await recordRequest(app, tx, asker, command, request);
    if (openingOf((await logOf(tx, stream)).history) === command) return stream;
    throw new Error(`The request to mend the defects was not opened: a stream is named ${stream} already.`);
  });
}

async function mayAskToMendDefects(
  { store }: Pick<Application, "store">,
  project: ProjectConfig,
  read: StreamId,
): Promise<boolean> {
  if (project.improve === undefined) return false;
  const { history } = await store.transaction((tx) => logOf(tx, read));
  return !isStreamOpenedToMendDefects(history);
}

export async function carryOutDefectsReport(
  app: Application,
  project: ProjectConfig,
  { stream }: PendingEffect,
  { commit, tier, readBy, findings }: DefectsEffect,
): Promise<Answer> {
  const defects = { stream, commit, tier, readBy, findings };
  if (await mayAskToMendDefects(app, project, stream)) {
    const opened = await openMendingRequestOnce(app, project, defects);
    return { type: "ReportDefectsTaken", outcome: { kind: "request", stream: opened } };
  }
  const place = await app.defectIssues.openDefectIssue(project, defects);
  return {
    type: "ReportDefectsTaken",
    outcome: place === undefined ? { kind: "nowhere" } : { kind: "issue", place },
  };
}
