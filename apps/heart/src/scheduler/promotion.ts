import type { Card } from "@boros/shared";
import { dependencyResolver } from "./dependencies";

/**
 * Which backlog cards boros promotes to Ready by itself (HEART-148, ADR 0073): the backlog dependencies of Ready cards,
 * transitively, and the near-term backlog of the next delivery wave once the current one is nearly done (ADR 0066).
 * Pure: the heart runs each promotion through the head's promote_card path.
 */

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
      if (dep?.status !== "backlog") continue;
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

/**
 * The next wave's near-term backlog cards, when the lowest milestone with open work has fewer than `threshold` open
 * cards. Only the milestone right after it is promoted: one wave at a time. Milestones count when they hold open
 * work or near-term backlog cards; long-term backlog cards never hold or start a wave. A threshold of 0 never
 * promotes a wave.
 */
export function wavePromotions(cards: Card[], threshold: number): Promotion[] {
  if (threshold <= 0) return [];
  const counted = cards.filter(
    (c) => ACTIVE.has(c.status) || (c.status === "backlog" && (c.backlog ?? "near-term") === "near-term"),
  );
  const versions = [...new Set(counted.map((c) => c.version))].sort(compareVersions);
  const open = counted.filter((c) => ACTIVE.has(c.status));
  const lowest = [...new Set(open.map((c) => c.version))].sort(compareVersions)[0];
  let next: string | undefined;
  if (lowest === undefined) next = versions[0];
  else {
    if (open.filter((c) => c.version === lowest).length >= threshold) return [];
    next = versions.find((v) => compareVersions(v, lowest) > 0);
  }
  if (next === undefined) return [];
  return counted
    .filter((c) => c.version === next && c.status === "backlog")
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((card) => ({ card, wave: next }));
}

/** Every promotion due now: dependencies first, then the next wave, each card once. */
export function planPromotions(cards: Card[], wavePromoteAt: number): PromotionPlan {
  const deps = dependencyPromotions(cards);
  const cycle = new Set(deps.cycles.flat());
  const taken = new Set(deps.promotions.map((p) => p.card.id));
  const wave = wavePromotions(cards, wavePromoteAt).filter(
    (p) => !taken.has(p.card.id) && !cycle.has(p.card.id),
  );
  return { promotions: [...deps.promotions, ...wave], cycles: deps.cycles };
}
