import {
  type CommitId,
  type EffectId,
  findChecksAwaitedBy,
  type Instant,
  isUrgent,
  orderRoundsToSend,
  type RoundInLine,
  type RoundToSend,
  type StreamId,
} from "@boros/kernel";
import { logOf } from "../log/log.ts";
import type { CheckOnTrunk } from "../merge/check-on-trunk.ts";
import type { Application, Origin, PendingEffect, StoredEvent, WorkTransaction } from "../ports.ts";
import { nameRoundAfterWaits } from "./wait-for-trunk.ts";

type OfStream = { readonly stream: StreamId };

type RoundAskedByStream = OfStream & { readonly asked: RoundToSend };

export type RoundWaitingToBeSent = RoundInLine & OfStream;

export type SentRound = { readonly round: EffectId; readonly commit: CommitId; readonly sentAt: Instant };

export type LineOfRounds = {
  readonly waiting: readonly RoundWaitingToBeSent[];
  readonly sent: readonly SentRound[];
};

function isEffectOfProject({ origin }: PendingEffect, { organization, project }: Origin): boolean {
  return origin.organization === organization && origin.project === project;
}

function findSentRound(history: readonly StoredEvent[], round: EffectId): SentRound | undefined {
  return history.reduce<SentRound | undefined>(
    (known, { meta, body }) =>
      body.type === "ChecksSent" && body.round === round
        ? { round, commit: body.commit, sentAt: known?.sentAt ?? meta.occurredAt }
        : known,
    undefined,
  );
}

function canRoundGoOnNow(
  { id, retryAt }: PendingEffect,
  checks: readonly CheckOnTrunk[],
  now: Instant,
): boolean {
  const isTryDue = retryAt === undefined || retryAt <= now;
  return isTryDue && !checks.some(({ waiting }) => waiting.includes(id));
}

export async function readLineOfRounds(
  { clock, ids }: Pick<Application, "clock" | "ids">,
  tx: Pick<WorkTransaction, "pendingEffects" | "eventsOf" | "checksOnTrunkOf">,
  origin: Origin,
): Promise<LineOfRounds> {
  const now = clock.now();
  const checks = await tx.checksOnTrunkOf(origin);
  const notSent: RoundAskedByStream[] = [];
  const sent: SentRound[] = [];
  for (const pending of await tx.pendingEffects()) {
    const { id, stream, effect } = pending;
    if (effect.kind !== "AwaitChecks" || !isEffectOfProject(pending, origin)) continue;
    const { purpose, ask } = effect;
    const { history, state } = await logOf(tx, stream);
    const round = nameRoundAfterWaits({ ids }, pending, checks) ?? id;
    const sentRound = findSentRound(history, round);
    if (sentRound) sent.push(sentRound);
    else if (findChecksAwaitedBy(state)?.ask === ask && canRoundGoOnNow(pending, checks, now))
      notSent.push({ stream, asked: { round, purpose, isStreamUrgent: isUrgent(state) } });
  }
  const { line } = orderRoundsToSend(notSent.map(({ asked }) => asked));
  const waiting = line.flatMap((next) =>
    notSent.filter(({ asked }) => asked.round === next.round).map(({ stream }) => ({ ...next, stream })),
  );
  return { waiting, sent };
}
