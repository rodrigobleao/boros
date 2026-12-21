import type { Card, GoalItem } from "@boros/shared";
import { dependencyResolver } from "../scheduler/dependencies";
import { unproducedContracts, unproducedReason } from "../scheduler/preflight";
import { longTermHolds, longTermReason } from "../scheduler/promotion";
import { blockers, frozenContracts } from "../scheduler/select";

const FINISHED: ReadonlySet<string> = new Set(["done", "cancelled"]);
/** The running statuses, the one nearest its end first. */
const RUNNING: readonly string[] = ["merging", "review", "in_progress"];

const time = (iso: string | undefined): number => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(at) ? Number.POSITIVE_INFINITY : at;
};

/** What a goal's checklist reads of its project, besides the cards. */
export interface GoalBoard {
  /**
   * Why this Ready card is not starting now, in the scheduler's words, or null when nothing holds it. Asked for each
   * card: the board's own `startHold` is the hold of the first card of the start queue, shown once for the column,
   * and says nothing of any other card.
   */
  hold?: (card: Card) => string | null;
  /**
   * The cards waiting in the merge queue: a card whose one open dependency is among them starts from that card's
   * branch (FIX-57), so it does not wait for it.
   */
  queued?: ReadonlySet<string>;
}

/**
 * A goal's cards as its checklist shows them, from the project's cards as the board shows them (`boardView`: each
 * card's queue place, stall and done time) and what the scheduler says of each (`GoalBoard`).
 *
 * Run order: the finished cards in the order they finished, then the running ones (the one nearest its end first,
 * then the one that started first), then the Ready cards that can start by their place in the start queue, then the
 * cards that cannot start yet, each after the cards it waits for (a dependency, or the unfinished producer of a
 * contract it consumes). A Ready card a bite deferred has a place in the start queue while it still waits for
 * another card, and one that consumes a contract no card produces is skipped by the scheduler: both are cards that
 * cannot start yet, and say why instead of a place. A card the project does not hold comes last. Cards the rules leave level keep the order the goal named
 * them in.
 *
 * `met` are the cards the goal's own events saw done, each with when: such a card is done for the whole list (its
 * own line, its place among the finished and what waits for it) even before the cache says so.
 */
export function goalItems(
  ids: readonly string[],
  board: readonly Card[],
  met: ReadonlyMap<string, string | null>,
  scheduler: GoalBoard = {},
): GoalItem[] {
  const cards = board.map((c) => {
    const at = met.get(c.id);
    if (at === undefined) return c;
    // Done on the board with no time recorded there: the time its own event recorded places it among the finished.
    if (c.status === "done") return at && !c.doneAt ? { ...c, doneAt: at } : c;
    // The board's own words for an open card (its queue place, hold or stall) no longer hold.
    const { startQueue: _queue, startHold: _hold, waiting: _waiting, ...rest } = c;
    const doneAt = at ?? c.doneAt;
    return { ...rest, status: "done" as const, ...(doneAt ? { doneAt } : {}) };
  });
  const resolve = dependencyResolver(cards);
  const byId = new Map(cards.map((c) => [c.id, c]));
  const frozen = frozenContracts([...cards]);
  const longTerm = new Map(longTermHolds([...cards]).map((h) => [h.card, h]));
  const unproduced = unproducedContracts([...cards]);
  /** What keeps a card that is not running from starting, in the scheduler's words; empty when nothing does. */
  const held = (card: Card): string[] => blockers(card, byId, frozen, scheduler.queued);
  const find = (ref: string): Card | undefined => {
    const found = resolve(ref);
    return found.ok ? found.card : undefined;
  };
  const done = (card: Card | undefined): boolean => card?.status === "done";

  /** The unfinished cards this one waits for: its dependencies, and the producers of the contracts it consumes. */
  const waitsFor = (card: Card): Card[] => {
    const deps = (card.dependsOn ?? []).flatMap((ref) => {
      const dep = find(ref);
      return dep ? [dep] : [];
    });
    const open = (card.consumes ?? []).filter((c) => !frozen.has(c));
    const producers = open.length === 0 ? [] : cards.filter((c) => c.produces?.some((p) => open.includes(p)));
    const unfinished = [...new Set(deps)].filter((c) => c.id !== card.id && !FINISHED.has(c.status));
    // Its one open dependency waits in the merge queue: the card starts from that branch, and waits for nothing.
    const first = unfinished[0];
    const fromQueue =
      unfinished.length === 1 && first !== undefined && scheduler.queued?.has(first.id) === true;
    return [...new Set([...(fromQueue ? [] : unfinished), ...producers])].filter(
      (c) => c.id !== card.id && !FINISHED.has(c.status),
    );
  };

  /** How many cards must end, one after the other, before this one can start. Each card is worked out once. */
  const depths = new Map<string, number>();
  const visiting = new Set<string>();
  const depth = (card: Card): number => {
    const known = depths.get(card.id);
    if (known !== undefined) return known;
    // A cycle: the card met again on its own path adds nothing.
    if (visiting.has(card.id)) return 0;
    visiting.add(card.id);
    const open = waitsFor(card);
    const d = open.length === 0 ? 0 : 1 + Math.max(...open.map(depth));
    visiting.delete(card.id);
    depths.set(card.id, d);
    return d;
  };

  const rank = (card: Card | undefined): [number, number, number] => {
    if (!card) return [4, 0, 0];
    if (done(card) || card.status === "cancelled") return [0, time(card.doneAt), 0];
    const running = RUNNING.indexOf(card.status);
    if (running >= 0) return [1, running, time(card.attemptStartedAt)];
    const startable = held(card).length === 0 && !unproduced.has(card.id);
    if (card.status === "ready" && card.startQueue && startable) return [2, card.startQueue.position, 0];
    return [3, depth(card), 0];
  };

  const waiting = (card: Card | undefined): string | null => {
    if (!card || done(card) || card.status === "cancelled") return null;
    if (card.waiting) return card.waiting.reason;
    if (RUNNING.includes(card.status)) return null;
    if (card.status === "ready" || card.status === "backlog") {
      const open = held(card);
      if (open.length > 0) {
        // Behind a long-term backlog card only the user releases it (ADR 0109): the line says which, and how.
        const hold = longTerm.get(card.id);
        return `waits for ${open.join(", ")}${hold ? `. ${longTermReason(hold)}` : ""}`;
      }
      const missing = unproduced.get(card.id);
      if (missing) return unproducedReason(missing);
      if (card.status === "backlog") return null;
      // The card's own hold, never the board's: that one is the first queued card's, shown for the whole column.
      const hold = scheduler.hold?.(card) ?? null;
      if (hold) return hold;
      return card.startQueue
        ? `place ${card.startQueue.position} in the start queue (${card.startQueue.reason})`
        : null;
    }
    // Blocked, waiting for a decision or an approval: why, as the board tells it.
    return card.attemptNote ?? null;
  };

  return ids
    .map((id, i) => {
      const card = find(id);
      return { id, i, card, rank: rank(card) };
    })
    .sort(
      (a, b) => a.rank[0] - b.rank[0] || cmp(a.rank[1], b.rank[1]) || cmp(a.rank[2], b.rank[2]) || a.i - b.i,
    )
    .map(({ id, card }) => ({
      card: id,
      title: card?.title ?? id,
      status: card?.status ?? null,
      waiting: waiting(card),
    }));
}

/** Compares two ranks that may both be infinite (no time recorded): those are level. */
function cmp(a: number, b: number): number {
  return a === b ? 0 : a < b ? -1 : 1;
}
