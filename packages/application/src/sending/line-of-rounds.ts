import {
  type CommitId,
  type EffectId,
  findChecksAwaitedBy,
  findJobsToldStuckInRound,
  type Instant,
  isUrgent,
  MS_PER_SECOND,
  orderRoundsToSend,
  type RoundInLine,
  type RoundToSend,
  type StreamId,
} from "@boros/kernel";
import { logOf } from "../log/log.ts";
import type { CheckOnTrunk } from "../merge/check-on-trunk.ts";
import type { Application, Origin, PendingEffect, StoredEvent, WorkTransaction } from "../ports.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import type { ProjectConfig } from "../project/project.ts";
import { nameRoundInLine } from "./name-of-round.ts";

export const ROUND_LOOK_INTERVAL_MS = 15 * MS_PER_SECOND;

type OfStream = { readonly stream: StreamId };

type RoundAskedByStream = OfStream & { readonly asked: RoundToSend };

export type RoundWaitingToBeSent = RoundInLine & OfStream;

export type SentRound = { readonly round: EffectId; readonly commit: CommitId; readonly sentAt: Instant };

export type LineOfRounds = {
  readonly waiting: readonly RoundWaitingToBeSent[];
  readonly sent: readonly SentRound[];
};

export function isEffectOfProject({ origin }: PendingEffect, { organization, project }: Origin): boolean {
  return origin.organization === organization && origin.project === project;
}

export function findSentRound(history: readonly StoredEvent[], round: EffectId): SentRound | undefined {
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
  // why: a round that waits its turn is put off until its next look, and would lose its place to the ones behind it; held by "keeps the place of a round that is put off until its next look"
  const isNextLookNear = retryAt === undefined || retryAt <= now + ROUND_LOOK_INTERVAL_MS;
  return isNextLookNear && !checks.some(({ waiting }) => waiting.includes(id));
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
    const { stream, effect } = pending;
    if (effect.kind !== "AwaitChecks" || !isEffectOfProject(pending, origin)) continue;
    const { purpose, ask, roundOwed } = effect;
    const { history, state } = await logOf(tx, stream);
    const round = nameRoundInLine({ ids }, pending, checks);
    const sentRound = findSentRound(history, round);
    if (sentRound) {
      if (findJobsToldStuckInRound(history, round) === undefined) sent.push(sentRound);
    } else if (
      !roundOwed &&
      findChecksAwaitedBy(state)?.ask === ask &&
      canRoundGoOnNow(pending, checks, now)
    ) {
      notSent.push({ stream, asked: { round, purpose, isStreamUrgent: isUrgent(state) } });
    }
  }
  const { line } = orderRoundsToSend(notSent.map(({ asked }) => asked));
  const waiting = line.flatMap((next) =>
    notSent.filter(({ asked }) => asked.round === next.round).map(({ stream }) => ({ ...next, stream })),
  );
  return { waiting, sent };
}

export async function countRoundsAheadOfEachStream(
  app: Pick<Application, "clock" | "ids" | "policy" | "store">,
  project: ProjectConfig,
): Promise<ReadonlyMap<StreamId, number>> {
  // why: without the order the log never says that a round was sent, and each would be read as waiting to be; held by "are not counted when the policy does not order the rounds, though none is said to be sent"
  if (!app.policy.gates.sendChecksInOrder) return new Map();
  const { waiting } = await app.store.transaction((tx) =>
    readLineOfRounds(app, tx, originOfProject(project)),
  );
  return new Map(waiting.map(({ stream }, roundsAhead) => [stream, roundsAhead]));
}
