import type { Card } from "@boros/shared";
import type { CardWait } from "../autopilot/stall";
import { type InfraRerun, infraRerunText } from "../pipeline/runner/ci-gate";
import { type LoopRecord, loopBlockedText, loopWaitText } from "../pipeline/runner/loop-guard";

/** A card in progress or in review with no progress for this long shows a waiting state on the board (UI-54). */
export const WAITING_MINUTES = 10;

/** The open circuit breaker's diagnosis, and the cards whose failures it groups. */
export interface BreakerWaiting {
  summary: string;
  action: string;
  cards: readonly string[];
}

export interface WaitingInput {
  card: Pick<Card, "id" | "status">;
  now: number;
  /** When the card last showed progress (ms), or null when unknown. */
  progressAt: number | null;
  /** Why the card shows no progress without being stalled (the stall watch's reading), or null. */
  wait: CardWait | null;
  /** The project's open breaker once diagnosed, or null. */
  breaker: BreakerWaiting | null;
  /** The card's reruns of CI red on GitHub infrastructure (boros#1450), or null when it has none. */
  infraRerun?: InfraRerun | null;
  /** The card's phase loop with no state change (boros#1425), or null when it has none. */
  loop?: LoopRecord | null;
}

const WAIT_TEXT: Record<Exclude<CardWait, "owned">, string> = {
  quota: "waiting for the usage window to reset",
  network: "waiting for the network to come back",
  user: "waiting for an answer",
};

/** The id of a card named in a text (`FIX-12` or `repo#12`), or undefined. */
function cardIn(text: string): string | undefined {
  return /\b(?:[A-Z][A-Z0-9]*-\d+|[\w.-]+#\d+)\b/.exec(text)?.[0];
}

/**
 * The board's waiting state of a card (UI-54), or null for a card that moves: one that is not in progress or in
 * review, that progressed within WAITING_MINUTES, or that another watcher owns (a running turn, the merge queue).
 * A card whose CI fails on a test that also fails on other cards names the breaker's diagnosis and its fixing card. A
 * card whose CI is rerun after failing on GitHub infrastructure says so with the rerun count at once (boros#1450),
 * also while it merges. A card whose phase loop waits before its next round, or that the loop blocked, names the loop,
 * its phases and the next try time or the block cause (boros#1425).
 */
export function cardWaiting(i: WaitingInput): NonNullable<Card["waiting"]> | null {
  const loop = i.loop;
  // A loop waiting before its next round names it at once, its phases and the next try (boros#1425).
  if (
    loop &&
    !loop.blocked &&
    loop.nextAt !== undefined &&
    Date.parse(loop.nextAt) > i.now &&
    (i.card.status === "merging" || i.card.status === "in_progress" || i.card.status === "review")
  )
    return { reason: loopWaitText(loop), since: loop.since };
  // A loop that reached its limit blocked the card: the block cause names it.
  if (loop?.blocked && i.card.status === "blocked")
    return { reason: loopBlockedText(loop), since: loop.since };
  const infra = i.infraRerun;
  if (
    infra &&
    !infra.exhausted &&
    (i.card.status === "merging" || i.card.status === "in_progress" || i.card.status === "review")
  )
    return { reason: infraRerunText(infra), since: infra.since };
  if (i.card.status !== "in_progress" && i.card.status !== "review") return null;
  if (i.progressAt === null || i.now - i.progressAt < WAITING_MINUTES * 60_000) return null;
  const since = new Date(i.progressAt).toISOString();
  if (i.breaker?.cards.includes(i.card.id)) {
    const fixedBy = cardIn(i.breaker.action);
    return {
      reason: i.breaker.summary.replace(/^Diagnosis:\s*/, ""),
      since,
      ...(fixedBy ? { fixedBy } : {}),
    };
  }
  if (i.wait === "owned") return null;
  return { reason: i.wait ? WAIT_TEXT[i.wait] : "no progress recorded", since };
}
