import type { CardStatus, LoggedEvent } from "@boros/shared";
import type { Heart } from "../heart";
import type { TrialFate } from "../safety/breakers";
import { listedKey } from "./support";

/**
 * What a half-open try's card status means for its breaker (boros#1428). `null`: the card is gone from the board.
 * Done closes the breaker; blocked opens it again; cancelled, backlog or gone frees the try. Any other status is a run
 * that may still merge. A status alone never says whether a done card merged: trialFate() tells `merged` apart.
 */
export function fateOf(status: CardStatus | null): TrialFate {
  if (status === "done") return "done";
  if (status === "blocked") return "blocked";
  if (status === null || status === "cancelled" || status === "backlog") return "ended";
  return "live";
}

/**
 * What became of a project's half-open try, from the card cache. A cached card says it whatever was listed; a card
 * missing from the cache is gone from the board only once the project's board was listed, and `unknown` before: an
 * empty cache is not a deleted try. A done card is `merged` only when its `card.merged` event is in the log: a done
 * seen on the board (an issue GitHub closed) says nothing of how it ended, so it stays `done`, a done with no merge of
 * it recorded.
 */
export function trialFate(heart: Heart, project: string, card: string): TrialFate {
  const cached = heart.cachedCard(project, card);
  if (!cached) return heart.d.db.kvGet(listedKey(project)) === null ? "unknown" : "ended";
  const fate = fateOf(cached.status);
  if (fate !== "done") return fate;
  // A card whose id changed (ADR 0035) keeps its old id on its earlier events.
  const ids = [...new Set([card, cached.id, ...(cached.alias ? [cached.alias] : [])])];
  const merged = heart.d.db.get<{ n: number }>(
    `SELECT 1 AS n FROM events WHERE project = ? AND kind = 'card.merged' AND card IN (${ids.map(() => "?").join(", ")}) LIMIT 1`,
    project,
    ...ids,
  );
  return merged ? "merged" : "done";
}

/** Name of the event consumer that settles a half-open try whose card ended (boros#1428). */
export const BREAKER_TRIAL_CONSUMER = "breaker-trial";

/** The statuses that end a half-open try without its merge being told. */
const ENDS: ReadonlySet<string> = new Set<CardStatus>(["done", "cancelled", "backlog"]);

/**
 * The consumer of the event log (ADR 0072) that settles half-open tries (boros#1428): a card's status changing to done,
 * cancelled or backlog, and a listing of the board (a card gone from it records no status change), reconcile the
 * project's breaker with what its try's card is now. It reads the current card, so a replayed event repeats nothing;
 * the breaker's new state and its digest note commit in one transaction, so a failed note leaves the breaker as it
 * was for the consumer's retry.
 */
export function settleTrialOn(heart: Heart, event: LoggedEvent): void {
  const project =
    event.kind === "card.status_changed" && ENDS.has(event.data.to)
      ? event.project
      : event.kind === "board.listed"
        ? event.data.project
        : null;
  if (project) heart.safety.reconcile(project);
}
