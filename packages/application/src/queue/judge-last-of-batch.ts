import {
  type Answer,
  type CommitId,
  type Effect,
  type GateOutcome,
  type HappenedToEntryBatch,
  keepEntryBatchAfter,
  type StreamId,
} from "@boros/kernel";
import { WorkDropped } from "../agent/closing.ts";
import {
  havePassedAtEntry,
  judgeHeadByUnheldGates,
  readHeadForUnheldGates,
  refuseHeadNotSealedByBoros,
} from "../gates/carry-out-entry-gates.ts";
import {
  chooseSealedChangeForRemoteChecks,
  cutDetailToReportLength,
  namingWhatPassed,
} from "../gates/carry-out-gates.ts";
import { listUnheldGates } from "../gates/gate-request.ts";
import { remotelyChecked } from "../gates/remote-checks.ts";
import type { WaitForTrunk } from "../gates/wait-for-trunk.ts";
import type { PolicyOfEntry } from "../merge/entry-line.ts";
import { type ReaderOfLineOfProject, readLineOfProject } from "../merge/take-back-from-other.ts";
import type { Application, PendingEffect, WorkTransaction } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { recordChecksSentOnce } from "../sending/record-checks-sent.ts";
import type { WaitForTurn } from "../sending/wait-for-turn.ts";

export type KeeperOfLineOfProject = ReaderOfLineOfProject & Pick<WorkTransaction, "keepKnownOfEntryBatch">;
export type EndOfEffect = Answer | WaitForTrunk | WaitForTurn | undefined;
export type LastOfBatch = { readonly pending: PendingEffect; readonly head: CommitId };

type AwaitChecksEffect = Extract<Effect, { kind: "AwaitChecks" }>;

export const TURN_ENDED: WaitForTrunk = { type: "WaitForTrunk", next: { kind: "turn_ended" } };

export async function keepBatchAsLineHasIt(
  tx: KeeperOfLineOfProject,
  { origin }: Pick<PendingEffect, "origin">,
  policy: PolicyOfEntry,
  happened?: HappenedToEntryBatch,
): Promise<void> {
  const line = await readLineOfProject(tx, origin, policy);
  if (line === undefined) return;
  const known = happened === undefined ? line.known : keepEntryBatchAfter(line.known, happened);
  await tx.keepKnownOfEntryBatch(origin, known);
}

async function endTurnWithWhatHappened(
  { store, policy }: Pick<Application, "policy" | "store">,
  { pending }: LastOfBatch,
  happened: HappenedToEntryBatch,
): Promise<EndOfEffect> {
  await store.transaction(async (tx) => {
    await keepBatchAsLineHasIt(tx, pending, policy, happened);
    await tx.postponeEffect(pending.id);
  });
  return TURN_ENDED;
}

async function hasTrunkMovedFromUnder(
  { workspaces }: Pick<Application, "workspaces">,
  project: ProjectConfig,
  stream: StreamId,
): Promise<boolean> {
  const trunk = await workspaces.trunkHead(project);
  return (await workspaces.trunkCommitUnder(project, stream)) !== trunk;
}

async function isStillJudgedAsLast(
  { store, policy }: Pick<Application, "policy" | "store">,
  { pending: { origin }, head }: LastOfBatch,
): Promise<boolean> {
  const line = await store.transaction((tx) => readLineOfProject(tx, origin, policy));
  return JSON.stringify(line?.does) === JSON.stringify({ kind: "judged_as_last", head });
}

async function settleOutcomeForAll(
  app: Pick<Application, "policy" | "store">,
  last: LastOfBatch,
  judged: GateOutcome,
): Promise<EndOfEffect> {
  if (judged.kind === "failed")
    return endTurnWithWhatHappened(app, last, { kind: "refused", head: last.head });
  const isAnswerForBatch = await isStillJudgedAsLast(app, last);
  return isAnswerForBatch ? { type: "ReportGates", outcome: cutDetailToReportLength(judged) } : TURN_ENDED;
}

async function askRemoteAboutLast(
  app: Application,
  project: ProjectConfig,
  { pending, head }: LastOfBatch,
  { purpose, ask }: AwaitChecksEffect,
): Promise<GateOutcome> {
  const { stream, id: round } = pending;
  const history = await app.store.transaction((tx) => tx.eventsOf(stream));
  const asked = { history, renewedAs: undefined };
  const { sent } = await chooseSealedChangeForRemoteChecks(app, project, pending, asked);
  const sending = { round, purpose, ask, commit: sent };
  const recordSending = async (): Promise<undefined> => {
    const isAwaited =
      !app.policy.gates.sendChecksInOrder || (await recordChecksSentOnce(app, pending, sending));
    if (!isAwaited) throw new WorkDropped();
  };
  const there = await remotelyChecked<never>(app, project, stream, sent, recordSending);
  return namingWhatPassed(there, project, { commit: head, remote: true });
}

async function askUnheldGatesAboutLast(
  app: Application,
  project: ProjectConfig,
  { pending, head }: LastOfBatch,
): Promise<GateOutcome> {
  const { history } = await readHeadForUnheldGates(app, pending);
  refuseHeadNotSealedByBoros(pending.stream, { head, history });
  return judgeHeadByUnheldGates(app, project, pending, head);
}

async function takePassOfLast(
  app: Application,
  project: ProjectConfig,
  last: LastOfBatch,
): Promise<EndOfEffect> {
  const { head, pending } = last;
  const { stream } = pending;
  if (project.checks && !(await app.workspaces.hasFilesPassedByRemoteChecks(project, stream, head)))
    return { type: "ReportIntegration", outcome: { kind: "round_owed" } };
  const names = listUnheldGates(project).map(({ name }) => name);
  const history = await app.store.transaction((tx) => tx.eventsOf(stream));
  if (names.length > 0 && !havePassedAtEntry(history, head, names))
    return { type: "ReportIntegration", outcome: { kind: "gates_next" } };
  return endTurnWithWhatHappened(app, last, { kind: "passed", head });
}

export async function judgeLastForWholeBatch(
  app: Application,
  project: ProjectConfig,
  last: LastOfBatch,
  goOnAsToday: () => Promise<EndOfEffect>,
): Promise<EndOfEffect> {
  const { effect, stream } = last.pending;
  if (await hasTrunkMovedFromUnder(app, project, stream))
    return endTurnWithWhatHappened(app, last, { kind: "trunk_moved_from_outside" });
  switch (effect.kind) {
    case "AwaitChecks":
      if (!project.checks) return goOnAsToday();
      return settleOutcomeForAll(app, last, await askRemoteAboutLast(app, project, last, effect));
    case "RunGates":
      return settleOutcomeForAll(app, last, await askUnheldGatesAboutLast(app, project, last));
    default:
      return takePassOfLast(app, project, last);
  }
}
