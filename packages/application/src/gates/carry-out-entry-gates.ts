import {
  type Answer,
  areBothRoundsAwaited,
  type CommitId,
  type GateOutcome,
  type IntegrationOutcome,
  type StreamId,
} from "@boros/kernel";
import { stateOf } from "../log/history.ts";
import type { PutOnTrunkOutcome } from "../merge/way-onto-trunk.ts";
import type { Application, PendingEffect, StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { cutDetailToReportLength, nameStepsThatWroteRefusedLines, withCertainty } from "./carry-out-gates.ts";
import { listUnheldGates, requestUnheldGatesInCopy } from "./gate-request.ts";
import { tellTimesMeasured } from "./gate-runner.ts";
import { isSealedByBoros } from "./sealed-commit.ts";

function readHistory(
  { store }: Pick<Application, "store">,
  stream: StreamId,
): Promise<readonly StoredEvent[]> {
  return store.transaction((tx) => tx.eventsOf(stream));
}

export function havePassedAtEntry(
  history: readonly StoredEvent[],
  commit: CommitId,
  names: readonly string[],
): boolean {
  return history.some(
    ({ body }) =>
      body.type === "GatesPassed" &&
      body.purpose === "entry" &&
      body.commit === commit &&
      names.every((name) => body.gates?.includes(name)),
  );
}

function sayNotSealedByBoros(stream: StreamId, found: CommitId): Error {
  return new Error(
    `The branch of the stream ${stream} is at the commit ${found}. boros did not seal it as the change that enters the trunk, so no unheld gate was started.`,
  );
}

type HeadToEnter = {
  readonly head: CommitId;
  readonly history: readonly StoredEvent[];
  readonly isRemoteAskedBeside?: boolean;
};

export function refuseHeadNotSealedByBoros(
  stream: StreamId,
  { head, history }: Pick<HeadToEnter, "head" | "history">,
): void {
  if (!isSealedByBoros(history, head)) throw sayNotSealedByBoros(stream, head);
}

async function putSealedHeadOnTrunk(
  { workspaces }: Pick<Application, "workspaces">,
  project: ProjectConfig,
  stream: StreamId,
  { head, history, isRemoteAskedBeside }: HeadToEnter,
): Promise<PutOnTrunkOutcome> {
  refuseHeadNotSealedByBoros(stream, { head, history });
  const standing = await workspaces.putOnTopOfTrunk(project, stream, head);
  if (standing.kind === "rebased" && standing.onto === undefined)
    throw sayNotSealedByBoros(stream, standing.head);
  if (standing.kind !== "on_top" || !project.checks || isRemoteAskedBeside) return standing;
  if (await workspaces.hasFilesPassedByRemoteChecks(project, stream, head)) return standing;
  return { kind: "rebased", head, onto: await workspaces.trunkCommitUnder(project, stream) };
}

export async function answerBeforeLastGates(
  app: Pick<Application, "store" | "workspaces">,
  project: ProjectConfig,
  stream: StreamId,
  head: CommitId,
): Promise<IntegrationOutcome | undefined> {
  const names = listUnheldGates(project).map(({ name }) => name);
  if (names.length === 0) return undefined;
  const history = await readHistory(app, stream);
  if (havePassedAtEntry(history, head, names)) return undefined;
  const standing = await putSealedHeadOnTrunk(app, project, stream, { head, history });
  if (standing.kind === "in_trunk") return undefined;
  return standing.kind === "on_top" ? { kind: "gates_next" } : standing;
}

export async function readHeadForUnheldGates(
  app: Pick<Application, "store" | "gates">,
  { stream, id }: PendingEffect,
): Promise<HeadToEnter> {
  // why: forgetting takes away the mark of a round that was told to stop, so the log is read after it; held by "never starts them for a stream that is told to stop while its round is made ready"
  await app.gates.forgetRound({ stream, id });
  const history = await readHistory(app, stream);
  const state = stateOf(history);
  const isRemoteAskedBeside = areBothRoundsAwaited(state);
  if (state.status !== "proving" && !isRemoteAskedBeside)
    throw new Error(`The stream ${stream} no longer waits for its last gates before the trunk.`);
  return { head: state.head, history, isRemoteAskedBeside };
}

export async function judgeHeadByUnheldGates(
  app: Pick<Application, "workspaces" | "gates">,
  project: ProjectConfig,
  { stream, id }: PendingEffect,
  commit: CommitId,
): Promise<GateOutcome> {
  const path = await app.workspaces.export(project, stream, commit);
  const request = requestUnheldGatesInCopy(project, { ref: { stream, id }, workspace: { stream, path } });
  const ending = await app.gates.runRound(request);
  const measured = tellTimesMeasured(ending.times);
  if (ending.kind !== "passed") return { ...withCertainty(ending, request.gates), ...measured };
  return { kind: "passed", commit, gates: listUnheldGates(project).map(({ name }) => name), ...measured };
}

export async function carryOutEntryGates(
  app: Pick<Application, "store" | "workspaces" | "gates" | "troubles">,
  project: ProjectConfig,
  pending: PendingEffect,
): Promise<Answer> {
  const { stream } = pending;
  if (listUnheldGates(project).length === 0)
    return { type: "ReportGates", outcome: { kind: "passed", gates: [] } };
  const toEnter = await readHeadForUnheldGates(app, pending);
  const standing = await putSealedHeadOnTrunk(app, project, stream, toEnter);
  if (standing.kind === "in_trunk") return { type: "ReportGates", outcome: { kind: "passed", gates: [] } };
  if (standing.kind !== "on_top") return { type: "ReportIntegration", outcome: standing };
  const answered = await judgeHeadByUnheldGates(app, project, pending, toEnter.head);
  const outcome =
    answered.kind === "failed"
      ? await nameStepsThatWroteRefusedLines(
          app,
          project,
          stream,
          { judged: toEnter.head, history: await readHistory(app, stream) },
          answered,
        )
      : answered;
  return { type: "ReportGates", outcome: cutDetailToReportLength(outcome) };
}
