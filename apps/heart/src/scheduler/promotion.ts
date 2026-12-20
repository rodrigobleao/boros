import type { Card } from "@boros/shared";
import { dependencyResolver } from "./dependencies";

/**
 * Which backlog cards boros promotes to Ready by itself (HEART-148, ADR 0073): the backlog dependencies of Ready cards,
 * transitively, and the near-term backlog of the next delivery wave once the current one is nearly done (ADR 0066),
 * wave after wave until none is left, the last milestone included (ADR 0110).
 * Pure: the heart runs each promotion through the head's promote_card path. A long-term backlog card is never promoted
 * or started by boros itself (ADR 0109): only the user's promote_card, or moving it to near-term, makes it Ready.
 */

/** A card parked in the long-term backlog lane: boros never promotes or starts it by itself (ADR 0109). */
export function isLongTerm(card: Pick<Card, "status" | "backlog">): boolean {
  return card.status === "backlog" && card.backlog === "long-term";
}

/** A Ready card held by a long-term backlog card it depends on, directly or through near-term backlog cards. */
export interface LongTermHold {
  card: string;
  dependency: string;
}

/** How the user releases a long-term backlog card: the only thing that ends the wait of a card it holds. */
export function longTermRelease(dependency: string): string {
  return `Promote ${dependency} with promote_card or move it to the near-term lane`;
}

/** Why a Ready card waits on a long-term backlog card, as its wait reason, the digest and the head say it. */
export function longTermReason(hold: LongTermHold): string {
  return `${hold.card} waits for ${hold.dependency}, a long-term backlog card: boros never promotes or starts long-term cards by itself (ADR 0109). ${longTermRelease(hold.dependency)}.`;
}

/** A backlog card to promote, and why. */
export interface Promotion {
  card: Card;
  /** The Ready card whose dependency chain needs it (dependency promotions only). */
  neededBy?: string;
  /** The milestone whose wave it belongs to (wave promotions only). */
  wave?: string;
}

/** What the planner found: the promotions, and the dependency cycles among backlog cards (never promoted). */
export interface PromotionPlan {
  promotions: Promotion[];
  /** Each cycle once, as the card ids around it, starting from the lowest id. */
  cycles: string[][];
}

/** Statuses of cards whose work is open: neither finished nor parked in the backlog. */
const ACTIVE: ReadonlySet<Card["status"]> = new Set<Card["status"]>([
  "ready",
  "in_progress",
  "review",
  "needs_decision",
  "blocked",
  "awaiting_approval",
]);

const versionKey = (v: string): number[] =>
  v
    .replace(/^v/, "")
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);

/** Milestones in delivery order: v0.3 before v0.10. */
export function compareVersions(a: string, b: string): number {
  const x = versionKey(a);
  const y = versionKey(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return a.localeCompare(b);
}

/** A card by its id, its old alias or its issue (`#12`, `repo#12`; ADR 0035, HEART-141). */
function lookup(cards: Card[]): (ref: string) => Card | undefined {
  const resolve = dependencyResolver(cards);
  return (ref) => {
    const found = resolve(ref);
    return found.ok ? found.card : undefined;
  };
}

/** The cycle's ids rotated to start from the lowest id, so the same cycle always reads the same. */
function canonical(cycle: string[]): string[] {
  const start = cycle.indexOf([...cycle].sort()[0] as string);
  return [...cycle.slice(start), ...cycle.slice(0, start)];
}

/**
 * The backlog cards that Ready cards depend on, directly or through other backlog cards. A cancelled or done
 * dependency is never promoted (nor followed); backlog cards on a dependency cycle are reported, not promoted.
 */
export function dependencyPromotions(cards: Card[]): PromotionPlan {
  const find = lookup(cards);
  const promotions = new Map<string, Promotion>();
  const cycles = new Map<string, string[]>();
  const onCycle = new Set<string>();
  const done = new Set<string>();

  // Depth-first from each Ready card, through backlog cards only: `path` holds the backlog cards being visited.
  const visit = (card: Card, neededBy: string, path: string[]): void => {
    for (const ref of card.dependsOn) {
      const dep = find(ref);
      // A long-term dependency is neither promoted nor followed (ADR 0109): longTermHolds names what it holds.
      if (dep?.status !== "backlog" || isLongTerm(dep)) continue;
      const at = path.indexOf(dep.id);
      if (at >= 0) {
        const cycle = canonical(path.slice(at));
        cycles.set(cycle.join(" → "), cycle);
        for (const id of cycle) onCycle.add(id);
        continue;
      }
      if (done.has(dep.id)) continue;
      if (!promotions.has(dep.id)) promotions.set(dep.id, { card: dep, neededBy });
      visit(dep, neededBy, [...path, dep.id]);
      done.add(dep.id);
    }
  };
  const ready = cards.filter((c) => c.status === "ready").sort((a, b) => a.id.localeCompare(b.id));
  for (const card of ready) visit(card, card.id, []);
  return {
    promotions: [...promotions.values()].filter((p) => !onCycle.has(p.card.id)),
    cycles: [...cycles.values()],
  };
}

/** Statuses of a dependency that no longer holds the card depending on it. */
const SETTLED: ReadonlySet<Card["status"]> = new Set<Card["status"]>(["done", "cancelled"]);

/**
 * The Ready cards a long-term backlog card holds (ADR 0109), each once with the first such dependency: directly, or
 * through any unfinished card between them, whatever its status. A near-term card on the way that dependency promotion
 * made Ready is itself held, and still passes the hold on to what depends on it. Sorted by card id.
 */
export function longTermHolds(cards: Card[]): LongTermHold[] {
  const find = lookup(cards);
  const holds: LongTermHold[] = [];
  const first = (card: Card, seen: Set<string>): string | undefined => {
    for (const ref of card.dependsOn) {
      const dep = find(ref);
      if (!dep || SETTLED.has(dep.status) || seen.has(dep.id)) continue;
      if (isLongTerm(dep)) return dep.id;
      seen.add(dep.id);
      const behind = first(dep, seen);
      if (behind) return behind;
    }
    return undefined;
  };
  const ready = cards.filter((c) => c.status === "ready").sort((a, b) => a.id.localeCompare(b.id));
  for (const card of ready) {
    const dependency = first(card, new Set([card.id]));
    if (dependency) holds.push({ card: card.id, dependency });
  }
  return holds;
}

/** The ids of the Ready cards a long-term backlog card holds: they wait for the user, and hold nothing else. */
export function heldByLongTerm(cards: Card[]): Set<string> {
  return new Set(longTermHolds(cards).map((h) => h.card));
}

/**
 * The next wave's near-term backlog cards, when the lowest milestone with open work has fewer than `threshold` open
 * cards: the lowest milestone, in version order, holding near-term backlog cards and not after the milestone right
 * after that lowest one. One wave at a time, until none is left: the lowest milestone's own near-term backlog counts as
 * its wave too, so the last milestone empties as well (boros#1558). Milestones count when they hold open work or
 * near-term backlog cards; long-term backlog cards never hold or start a wave, nor do the Ready cards they hold (ADR
 * 0109), nor the `parked` backlog cards (a pull waiting for an answer, failed or kept: heart/backlog-pull.ts). A
 * threshold of 0 never promotes a wave.
 */
export function wavePromotions(
  cards: Card[],
  threshold: number,
  parked: ReadonlySet<string> = new Set(),
): Promotion[] {
  if (threshold <= 0) return [];
  // A Ready card a long-term card holds waits for the user, for as long as they like: it is not open work of its wave.
  const held = heldByLongTerm(cards);
  const counted = cards.filter(
    (c) =>
      (ACTIVE.has(c.status) && !held.has(c.id)) ||
      (c.status === "backlog" && (c.backlog ?? "near-term") === "near-term" && !parked.has(c.id)),
  );
  const versions = [...new Set(counted.map((c) => c.version))].sort(compareVersions);
  const open = counted.filter((c) => ACTIVE.has(c.status));
  const lowest = [...new Set(open.map((c) => c.version))].sort(compareVersions)[0];
  const waiting = [...new Set(counted.filter((c) => c.status === "backlog").map((c) => c.version))].sort(
    compareVersions,
  );
  let next: string | undefined;
  if (lowest === undefined) next = waiting[0];
  else {
    if (open.filter((c) => c.version === lowest).length >= threshold) return [];
    // The milestone right after the lowest is the furthest a wave reaches: never two milestones ahead.
    const after = versions.find((v) => compareVersions(v, lowest) > 0);
    next = waiting.find((v) => after === undefined || compareVersions(v, after) <= 0);
  }
  if (next === undefined) return [];
  return counted
    .filter((c) => c.version === next && c.status === "backlog")
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((card) => ({ card, wave: next }));
}

/**
 * Every promotion due now: dependencies first, then the next wave, each card once. Never a long-term backlog card
 * (ADR 0109): the guard of the tick's automatic promotions (grooming keeps long-term cards in their lane with its own
 * guard, loops/grooming-guard.ts). Never a `parked` card either: a near-term card whose pull waits for the user's
 * answer, failed or was kept (boros#1558).
 */
export function planPromotions(
  cards: Card[],
  wavePromoteAt: number,
  parked: ReadonlySet<string> = new Set(),
): PromotionPlan {
  const deps = dependencyPromotions(cards);
  const cycle = new Set(deps.cycles.flat());
  const taken = new Set(deps.promotions.map((p) => p.card.id));
  const wave = wavePromotions(cards, wavePromoteAt, parked).filter(
    (p) => !taken.has(p.card.id) && !cycle.has(p.card.id),
  );
  return {
    promotions: [...deps.promotions, ...wave].filter((p) => !isLongTerm(p.card) && !parked.has(p.card.id)),
    cycles: deps.cycles,
  };
}
