import {
  chooseRoundsToSendNow,
  type EffectId,
  findChecksAwaitedBy,
  type Instant,
  InstantSchema,
  type JobsOfSentRound,
  orderRoundsToSend,
} from "@boros/kernel";
import { WaitGivenUp } from "../agent/closing.ts";
import type { Cursor } from "../log/cursor.ts";
import { logOf } from "../log/log.ts";
import { saidBy, subjectThatEnded } from "../log/troubles.ts";
import { isEffectHeldByPause } from "../orders/pauses-of-project.ts";
import type { Application, PendingEffect, StoredEvent, WorkTransaction } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import {
  findSentRound,
  type LineOfRounds,
  ROUND_LOOK_INTERVAL_MS,
  readLineOfRounds,
  type SentRound,
} from "./line-of-rounds.ts";
import {
  type AwaitedChecks,
  recordChecksSentIn,
  recordChecksSentOnce,
  type SendingOfRound,
} from "./record-checks-sent.ts";

export type WaitForTurn = {
  readonly type: "WaitForTurn";
  readonly next: { readonly kind: "look"; readonly at: Instant };
};

export type NotSent = { readonly kind: "not_awaited" } | { readonly kind: "waits_for_turn" };

export type TurnOfRound =
  | { readonly kind: "at_once" }
  | { readonly kind: "left_line" }
  | { readonly kind: "waits" }
  | { readonly kind: "first"; readonly readUpTo: Cursor };

type RoundThatAsks = AwaitedChecks & {
  readonly round: EffectId;
  readonly history: readonly StoredEvent[];
};

type JobsReadAtForge =
  | Exclude<JobsOfSentRound, { kind: "forge_could_not_say" }>
  | { readonly kind: "forge_could_not_say"; readonly failure: unknown };

type PlaceOfRound = { readonly line: LineOfRounds; readonly isAwaited: boolean; readonly isFirst: boolean };

export function lookAgainAtLineOfRounds({ clock }: Pick<Application, "clock">): WaitForTurn {
  const at = InstantSchema.parse(clock.now() + ROUND_LOOK_INTERVAL_MS);
  return { type: "WaitForTurn", next: { kind: "look", at } };
}

export function isRoundSentInTurn(
  { policy }: Pick<Application, "policy">,
  { purpose, roundOwed }: Pick<AwaitedChecks, "purpose" | "roundOwed">,
): boolean {
  return policy.gates.sendChecksInOrder === true && purpose !== "integration" && !roundOwed;
}

async function readPlaceOfRound(
  app: Application,
  tx: WorkTransaction,
  { stream, origin }: PendingEffect,
  { round, ask }: Pick<RoundThatAsks, "round" | "ask">,
): Promise<PlaceOfRound> {
  const line = await readLineOfRounds(app, tx, origin);
  const { state } = await logOf(tx, stream);
  return {
    line,
    isAwaited: findChecksAwaitedBy(state)?.ask === ask,
    isFirst: line.waiting[0]?.round === round,
  };
}

async function readJobsOfSentRound(
  { checks }: Pick<Application, "checks">,
  project: ProjectConfig,
  { commit, sentAt }: SentRound,
): Promise<JobsReadAtForge> {
  try {
    const { kind } = await checks.readJobsOfCommit(project, commit);
    return { kind, sentAt };
  } catch (failure) {
    if (failure instanceof WaitGivenUp) throw failure;
    return { kind: "forge_could_not_say", failure };
  }
}

async function askJobsUntilOneHolds(
  app: Application,
  project: ProjectConfig,
  { waiting, sent }: LineOfRounds,
): Promise<{ readonly known: readonly JobsReadAtForge[]; readonly mayLeave: boolean }> {
  const order = orderRoundsToSend(waiting);
  const known: JobsReadAtForge[] = [];
  let mayLeave = true;
  for (const round of sent.toSorted((one, other) => other.sentAt - one.sentAt)) {
    known.push(await readJobsOfSentRound(app, project, round));
    const { next } = chooseRoundsToSendNow(order, known, app.clock.now());
    mayLeave = next.kind === "send";
    if (!mayLeave) break;
  }
  return { known, mayLeave };
}

function tellWhetherForgeAnswered(
  { troubles }: Pick<Application, "troubles">,
  project: ProjectConfig,
  known: readonly JobsReadAtForge[],
): void {
  const about = `what waits for a machine at the forge of the project ${project.id}`;
  const unread = known.find((jobs) => jobs.kind === "forge_could_not_say");
  const wrong = unread
    ? [
        `${about} could not be read, and the next round of checks is not held back for it: ${saidBy(unread.failure)}`,
      ]
    : [];
  troubles.tell(subjectThatEnded(about), wrong);
}

async function mayFirstOfLineLeave(
  app: Application,
  project: ProjectConfig,
  line: LineOfRounds,
): Promise<boolean> {
  const { known, mayLeave } = await askJobsUntilOneHolds(app, project, line);
  // why: a look that asked nothing knows nothing of the forge, and would end a trouble that still stands; held by "tells nothing of the forge when no round was sent and it was not asked"
  if (known.length > 0) tellWhetherForgeAnswered(app, project, known);
  return mayLeave;
}

export async function askForTurnOfRound(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  asks: RoundThatAsks,
): Promise<TurnOfRound | undefined> {
  if (!app.policy.gates.sendChecksInOrder) return undefined;
  if (!isRoundSentInTurn(app, asks) || findSentRound(asks.history, asks.round)) return { kind: "at_once" };
  const { line, isAwaited, isFirst, readUpTo } = await app.store.transaction(async (tx) => ({
    ...(await readPlaceOfRound(app, tx, pending, asks)),
    readUpTo: await tx.lastCursor(),
  }));
  if (!isAwaited) return { kind: "left_line" };
  return isFirst && (await mayFirstOfLineLeave(app, project, line))
    ? { kind: "first", readUpTo }
    : { kind: "waits" };
}

async function hasLineGainedHolderSince(
  tx: Pick<WorkTransaction, "eventsAfter" | "lastCursor">,
  { origin }: PendingEffect,
  readUpTo: Cursor,
): Promise<boolean> {
  const recordedSince = await tx.eventsAfter(origin, readUpTo, await tx.lastCursor());
  return recordedSince.some(
    ({ event: { body } }) => body.type === "ChecksSent" || body.type === "StuckChecksWentOn",
  );
}

function recordFirstOfLineSent(
  app: Application,
  pending: PendingEffect,
  sending: SendingOfRound,
  readUpTo: Cursor,
): Promise<NotSent | undefined> {
  return app.store.transaction(async (tx) => {
    if (app.closing?.hasBegun() || (await isEffectHeldByPause(tx, pending))) throw new WaitGivenUp();
    const { isAwaited, isFirst } = await readPlaceOfRound(app, tx, pending, sending);
    const mayLeave = isFirst && !(await hasLineGainedHolderSince(tx, pending, readUpTo));
    if (isAwaited && !mayLeave) return { kind: "waits_for_turn" };
    return (await recordChecksSentIn(app, tx, pending, sending)) ? undefined : { kind: "not_awaited" };
  });
}

export async function recordSendingInTurn(
  app: Application,
  pending: PendingEffect,
  turn: Exclude<TurnOfRound, { kind: "left_line" }> | undefined,
  sending: SendingOfRound,
): Promise<NotSent | undefined> {
  if (turn === undefined) return undefined;
  switch (turn.kind) {
    case "at_once":
      return (await recordChecksSentOnce(app, pending, sending)) ? undefined : { kind: "not_awaited" };
    case "waits":
      return { kind: "waits_for_turn" };
    case "first":
      return recordFirstOfLineSent(app, pending, sending, turn.readUpTo);
  }
}
