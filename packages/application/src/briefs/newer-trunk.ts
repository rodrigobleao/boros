import type { CommitId, Continuation, StreamId } from "@boros/kernel";
import {
  findShortMendAnsweredByRun,
  isRefusalOfWholeChange,
  wasLastRefusalAtRemote,
} from "../log/refused-change.ts";
import type { Application, MarkLeft, StoredEvent, WorkspaceRef } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";

export type WorkOnNewerTrunk = { readonly marksLeft: readonly MarkLeft[] };

function hasFindingThatNeedsCurrentTrunk({ feedback }: Continuation): boolean {
  if (feedback?.kind !== "review_rejected") return false;
  return feedback.findings.some(({ needsCurrentTrunk }) => needsCurrentTrunk);
}

export async function isCurrentTrunkNeeded(
  { store }: Pick<Application, "store">,
  stream: StreamId,
  continues: Continuation,
): Promise<boolean> {
  if (hasFindingThatNeedsCurrentTrunk(continues)) return true;
  if (!isRefusalOfWholeChange(continues)) return false;
  const history = await store.transaction((tx) => tx.eventsOf(stream));
  return findShortMendAnsweredByRun(continues, history) === undefined && wasLastRefusalAtRemote(history);
}

export async function openWorkspaceOnCurrentTrunk(
  { workspaces }: Pick<Application, "workspaces">,
  project: ProjectConfig,
  stream: StreamId,
): Promise<WorkspaceRef> {
  const trunk = await workspaces.trunkHead(project);
  // why: a folder that is gone names no commit of the trunk under it, so it is made again first; held by "makes a folder that is gone again, on the trunk as it is now, and tells the run what became of its work"
  const reopened = await workspaces.reopen(project, stream);
  const hasTrunkMovedPastWork = trunk !== (await workspaces.trunkCommitUnder(project, stream));
  return hasTrunkMovedPastWork ? workspaces.replant(project, stream) : reopened;
}

function commitUnderRefusedWork(history: readonly StoredEvent[]): CommitId | undefined {
  const under = history.flatMap(({ body }) => {
    if (body.type === "StreamRebased") return [body.onto];
    return body.type === "RunSucceeded" ? [body.base] : [];
  });
  return under.at(-1);
}

export async function readWorkPutOnNewerTrunk(
  { workspaces }: Pick<Application, "workspaces">,
  project: ProjectConfig,
  stream: StreamId,
  history: readonly StoredEvent[],
): Promise<WorkOnNewerTrunk | undefined> {
  const under = await workspaces.trunkCommitUnder(project, stream);
  // why: a boros that died may have put the work there, so the log says where the refused work stood; held by "at call $atCall, $moment it took effect: the run is told the same, and the work enters once"
  if (under === commitUnderRefusedWork(history)) return undefined;
  return { marksLeft: await workspaces.marksLeft(project, stream) };
}
