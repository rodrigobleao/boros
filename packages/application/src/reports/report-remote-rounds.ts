import { ABSENT, type EffectId, evolve, findChecksAwaitedBy, type Instant } from "@boros/kernel";
import { z } from "zod";
import type { StoredEvent } from "../ports.ts";
import { medianOf } from "../shared/median.ts";

const medianMs = z.number().nonnegative().optional();

export const RoundsOfRemoteChecksSchema = z.object({
  sent: z.number().int().positive(),
  medianMsToBeSent: medianMs,
  medianMsAtForge: medianMs,
});
type RoundsOfRemoteChecks = z.infer<typeof RoundsOfRemoteChecksSchema>;

type AskForRemoteChecks = {
  readonly askedAt: Instant;
  readonly sentAtByRound: Map<EffectId, Instant>;
  endedAt?: Instant;
};

type PurposeOfRound = Extract<StoredEvent["body"], { type: "ChecksSent" }>["purpose"];

function isEndOfRoundFor(body: StoredEvent["body"], purpose: PurposeOfRound): boolean {
  const isEndOfSomeRound =
    body.type === "GatesPassed" ||
    body.type === "GatesFailed" ||
    body.type === "GatesAskedAgain" ||
    body.type === "GatesCouldNotRun";
  return isEndOfSomeRound && body.purpose === purpose;
}

function readAsksForRemoteChecks(history: readonly StoredEvent[]): AskForRemoteChecks[] {
  const asks = new Map<number, AskForRemoteChecks>();
  let state = ABSENT;
  for (const { meta, body } of history) {
    const awaitedBefore = findChecksAwaitedBy(state);
    state = evolve(state, body);
    const awaited = findChecksAwaitedBy(state);
    const open = awaitedBefore && asks.get(awaitedBefore.ask);
    if (open && isEndOfRoundFor(body, awaitedBefore.purpose)) open.endedAt = meta.occurredAt;
    if (awaited && !asks.has(awaited.ask)) {
      asks.set(awaited.ask, { askedAt: meta.occurredAt, sentAtByRound: new Map() });
    }
    if (open && body.type === "ChecksSent" && !open.sentAtByRound.has(body.round)) {
      open.sentAtByRound.set(body.round, meta.occurredAt);
    }
  }
  return [...asks.values()];
}

function msFromEarlierToLater(earlier: Instant, later: Instant): number {
  return Math.max(0, later - earlier);
}

function timeRoundsOfAsk({ askedAt, sentAtByRound, endedAt }: AskForRemoteChecks) {
  const sentAt = [...sentAtByRound.values()];
  const lastSentAt = sentAt.at(-1);
  return {
    sent: sentAt.length,
    msToBeSent: sentAt.slice(0, 1).map((firstSentAt) => msFromEarlierToLater(askedAt, firstSentAt)),
    msAtForge:
      lastSentAt === undefined || endedAt === undefined ? [] : [msFromEarlierToLater(lastSentAt, endedAt)],
  };
}

export function countRoundsOfRemoteChecks(
  histories: readonly (readonly StoredEvent[])[],
): RoundsOfRemoteChecks | undefined {
  const timed = histories.flatMap(readAsksForRemoteChecks).map(timeRoundsOfAsk);
  const sent = timed.reduce((total, ask) => total + ask.sent, 0);
  if (sent === 0) return undefined;
  return {
    sent,
    medianMsToBeSent: medianOf(timed.flatMap(({ msToBeSent }) => msToBeSent)),
    medianMsAtForge: medianOf(timed.flatMap(({ msAtForge }) => msAtForge)),
  };
}
