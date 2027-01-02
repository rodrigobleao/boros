import { type EntryBatch, keepEntryBatchAfter, type StreamId } from "@boros/kernel";
import { readEachLogOnce, readUrgentStreams } from "../log/named-streams.ts";
import { readOpenStreams } from "../log/open-streams.ts";
import type { Application, Origin, PendingEffect, WorkTransaction } from "../ports.ts";
import { nameProjectWithOrganization } from "../project/origin-of-project.ts";
import type { ProjectConfig } from "../project/project.ts";
import {
  type EntryLineByBatch,
  isPartOfIntegration,
  type PolicyOfEntry,
  readEntryLines,
} from "./entry-line.ts";

export type ReaderOfLineOfProject = Pick<
  WorkTransaction,
  | "checksOnTrunkOf"
  | "eventsOf"
  | "knownOfEntryBatchIn"
  | "openStreams"
  | "pendingEffects"
  | "wasUrgencyEverSaid"
>;

function isStanding({ standing }: EntryBatch, stream: StreamId): boolean {
  return standing.some((each) => each.stream === stream);
}

export async function readLineOfProject(
  tx: ReaderOfLineOfProject,
  origin: Origin,
  policy: PolicyOfEntry,
): Promise<EntryLineByBatch | undefined> {
  const open = await readOpenStreams(tx);
  const urgent = await readUrgentStreams(tx, open, readEachLogOnce(tx));
  const lines = await readEntryLines(tx, open, await tx.pendingEffects(), urgent, policy);
  const name = nameProjectWithOrganization(origin);
  return lines.find(({ goingOn }) => nameProjectWithOrganization(goingOn) === name);
}

export async function isToBeTakenBackFirst(
  tx: ReaderOfLineOfProject,
  pending: PendingEffect,
  policy: PolicyOfEntry,
): Promise<boolean> {
  const { stream, origin } = pending;
  const batchKept = (await tx.knownOfEntryBatchIn(origin))?.batch;
  if (isPartOfIntegration(pending) || !batchKept?.putOnAnother.includes(stream)) return false;
  const line = await readLineOfProject(tx, origin, policy);
  // why: once all of a batch entered, the line may hold nobody for the rule to choose from; held by "leaves alone one that entered with the last of its batch, when nobody is left in the line"
  const batch = line?.known.batch ?? batchKept;
  return batch.putOnAnother.includes(stream) && !isStanding(batch, stream);
}

function strikeStreamTakenBack(
  { store }: Pick<Application, "store">,
  { stream, origin }: PendingEffect,
): Promise<void> {
  return store.transaction(async (tx) => {
    const known = await tx.knownOfEntryBatchIn(origin);
    if (known === undefined) return;
    // why: the head that it stood with is gone once it is taken back, though the line may hold it still; held by "undoes the batch it stood in with one that left the line, though its own work is in the line still"
    const { batch, ...others } = isStanding(known.batch, stream)
      ? keepEntryBatchAfter(known, { kind: "left", stream })
      : known;
    const putOnAnother = batch.putOnAnother.filter((each) => each !== stream);
    await tx.keepKnownOfEntryBatch(origin, { ...others, batch: { ...batch, putOnAnother } });
  });
}

export async function takeBackFromOtherStream(
  app: Pick<Application, "store" | "workspaces">,
  project: ProjectConfig,
  pending: PendingEffect,
): Promise<void> {
  await app.workspaces.takeBackToOwnCommits(project, pending.stream);
  await strikeStreamTakenBack(app, pending);
}
