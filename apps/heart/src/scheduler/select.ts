import type { Card } from "@boros/shared";
import {
  type ConcurrencyRules,
  conflictWith,
  type Holder,
  region,
  STRICT_RULES,
  within,
} from "./concurrency";
import { parseScope, type Scope, scopesOverlap } from "./scope";

export interface SchedulingInput {
  cards: Card[];
  /** Contracts that consumers may rely on, e.g. "contract:auth-api@v1" (see frozenContracts). */
  frozenContracts: Set<string>;
  /** Running cards and the write scopes they lease. */
  leased: Holder[];
  /** Which overlaps block (FIX-87); absent: any overlap does, as before. */
  rules?: ConcurrencyRules;
  /** Scheduling rounds each Ready card has waited for a write scope (see ScopeWaits). */
  waited?: ReadonlyMap<string, number>;
}

/** After this many rounds waiting for a file, a card goes ahead of later cards that would take the same file. */
export const AGED_ROUNDS = 2;

/** A running card as the scheduler sees it, from its lease row; `card` when the card is known. */
export function holder(id: string, scopes: Scope[], card?: Card): Holder {
  return card ? { id, scopes, card } : { id, scopes };
}

export function scopesOf(card: Card): Scope[] {
  return card.writeScope.map((s) => parseScope(s, card.repo));
}

/**
 * A contract lives in the code (OpenAPI, shared types…). It is frozen once the card that produces it is done, or
 * when no open card produces it (it already exists). Consumers wait for it; then both sides may run in parallel.
 */
export function frozenContracts(cards: Card[]): Set<string> {
  const pending = new Set(
    cards.filter((c) => c.status !== "done" && c.status !== "cancelled").flatMap((c) => c.produces),
  );
  return new Set(cards.flatMap((c) => c.consumes).filter((id) => !pending.has(id)));
}

/** What a card waits for: each dependency that is not done, each consumed contract that is not frozen. */
export function blockers(card: Card, byId: Map<string, Card>, frozen: Set<string>): string[] {
  const deps = card.dependsOn
    .map((id) => ({ id, status: byId.get(id)?.status }))
    .filter((d) => d.status !== "done")
    .map((d) => `${d.id} (${d.status ?? "no such card"})`);
  const contracts = card.consumes
    .filter((c) => !frozen.has(c))
    .map((c) => `contract ${c} (produced by an unfinished card)`);
  return [...deps, ...contracts];
}

/** A card is ready when its status is ready and nothing blocks it: every dependency done, every contract frozen. */
export function isReady(card: Card, byId: Map<string, Card>, frozen: Set<string>): boolean {
  return card.status === "ready" && blockers(card, byId, frozen).length === 0;
}

/** How many open cards depend on this one, directly or transitively (the critical path weight). */
export function unblockCount(card: Card, cards: Card[]): number {
  const dependents = new Map<string, string[]>();
  for (const c of cards) {
    if (c.status === "done" || c.status === "cancelled") continue;
    for (const d of c.dependsOn) dependents.set(d, [...(dependents.get(d) ?? []), c.id]);
  }
  const seen = new Set<string>();
  const stack = [...(dependents.get(card.id) ?? [])];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(dependents.get(id) ?? []));
  }
  return seen.size;
}

function versionKey(v: string): number[] {
  return v
    .replace(/^v/, "")
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
}

function compareVersions(a: string, b: string): number {
  const x = versionKey(a);
  const y = versionKey(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * How urgent a card is for the queue: a critical fix (2) before any other critical card (1) before the rest (0).
 * Critical priority applies to every card type (FIX-111); among critical cards a fix goes first, since it repairs a
 * bug while the others add work.
 */
function urgency(card: Card): number {
  if (!card.priorityCritical) return 0;
  return card.type === "fix" ? 2 : 1;
}

/** Selection order (decision 22): critical fixes → other critical cards → critical path → lowest version → oldest. */
export function orderReady(ready: Card[], all: Card[]): Card[] {
  const weight = new Map(ready.map((c) => [c.id, unblockCount(c, all)]));
  return [...ready].sort((a, b) => {
    const crit = urgency(b) - urgency(a);
    if (crit !== 0) return crit;
    const path = (weight.get(b.id) ?? 0) - (weight.get(a.id) ?? 0);
    if (path !== 0) return path;
    const ver = compareVersions(a.version, b.version);
    if (ver !== 0) return ver;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

/** Ready cards in selection order. */
export function readyQueue(input: SchedulingInput): Card[] {
  const byId = new Map(input.cards.map((c) => [c.id, c]));
  const ready = input.cards.filter((c) => isReady(c, byId, input.frozenContracts));
  return orderReady(ready, input.cards);
}

export interface BatchPlan {
  picked: Card[];
  /** Ready cards (passing the filter) that wait for a write scope, with why. */
  waiting: Map<string, string>;
  /** Cards that wait because files they would write are reserved for an aged card (FIX-99), with the reservation. */
  reserved: Map<string, Reservation>;
}

/** Files held for an aged card that waits for them: no later card takes them until it starts (FIX-99). */
export interface Reservation {
  /** The aged card the files are held for. */
  by: string;
  region: Scope;
  /** The card (or cards, "A-1 or B-1") whose end frees what `by` waits for; null when `by` may start now. */
  until: string | null;
  /** Rounds `by` has waited. */
  rounds: number;
}

/** Why a card waits for a reservation, as the status, rattle and bite show it. */
export function reservationReason(r: Reservation, glob: string = r.region.glob): string {
  const until = r.until === null ? ", which starts first" : ` until ${r.until} ends`;
  return `${glob} is reserved for ${r.by}${until} (${r.by} waited ${r.rounds} rounds)`;
}

/** Which cards a batch may pick (see planBatch); every card passing the filter still holds back the files it waits for. */
export type Want = (c: Card) => boolean;

/**
 * Plan which cards start now: in queue order, a card starts when its write scope can be shared with the running cards
 * and those already picked under the rules (FIX-87). A card that waited more than AGED_ROUNDS rounds goes first, and
 * while it still cannot start, its whole write scope (but the files a merge always resolves) is reserved for it: no
 * later card takes any of those files until it starts, so cards that keep taking its other files cannot starve it
 * (FIX-99). A reservation only holds back cards after its card in the order, so two aged cards that overlap start one
 * after the other, never waiting on each other.
 *
 * `filter` says which Ready cards compete (they all reserve, in order); `want` which of them may be picked. A path that
 * starts one given card passes the project's filter and that card as `want`, so it respects the reservations of the
 * cards ahead of it.
 */
export function planBatch(
  input: SchedulingInput,
  slots: number,
  filter: (c: Card) => boolean = () => true,
  want: Want = () => true,
): BatchPlan {
  const rules = input.rules ?? STRICT_RULES;
  const waited = input.waited ?? new Map<string, number>();
  const picked: Card[] = [];
  const waiting = new Map<string, string>();
  const reserved = new Map<string, Reservation>();
  const holders: Holder[] = [...input.leased];
  const held: Reservation[] = [];
  const queue = readyQueue(input).filter(filter);
  const aged = (c: Card) => (waited.get(c.id) ?? 0) > AGED_ROUNDS;
  const ordered = [...queue.filter(aged), ...queue.filter((c) => !aged(c))];
  const reserve = (card: Card, until: string | null) => {
    const rounds = waited.get(card.id) ?? 0;
    for (const scope of scopesOf(card))
      if (!within(scope, rules.mergeable)) held.push({ by: card.id, region: scope, until, rounds });
  };
  for (const card of ordered) {
    const me = holder(card.id, scopesOf(card), card);
    const conflict = conflictWith(me, holders, rules);
    const behind = reservationOn(me, held, rules);
    if (behind) reserved.set(card.id, behind.reservation);
    const why = conflict?.reason ?? (behind ? reservationReason(behind.reservation, behind.glob) : null);
    // What frees the card: the running card it conflicts with, or the aged card ahead of it starting and ending.
    const until = conflict?.until ?? behind?.reservation.by;
    if (why !== null && until !== undefined) {
      waiting.set(card.id, why);
      if (aged(card)) reserve(card, until);
      continue;
    }
    if (!want(card) || picked.length >= slots) {
      // It could start but is not picked here: its files still wait for it, not for a card behind it.
      if (aged(card)) reserve(card, null);
      continue;
    }
    picked.push(card);
    holders.push(me);
  }
  return { picked, waiting, reserved };
}

/** The first reservation of another card that a card's scope would take, with the file they share. */
function reservationOn(
  me: Holder,
  held: Reservation[],
  rules: ConcurrencyRules,
): { reservation: Reservation; glob: string } | null {
  for (const h of held) {
    if (h.by === me.id) continue;
    for (const s of me.scopes) {
      if (!scopesOverlap(s, h.region)) continue;
      const shared = region(s, h.region);
      if (!within(shared, rules.mergeable)) return { reservation: h, glob: shared.glob };
    }
  }
  return null;
}

/**
 * Pick up to `slots` cards that can start now (see planBatch). With the strict rules (the default) these are
 * mutually independent: no two write scopes overlap.
 */
export function pickBatch(
  input: SchedulingInput,
  slots: number,
  filter: (c: Card) => boolean = () => true,
  want: Want = () => true,
): Card[] {
  return planBatch(input, slots, filter, want).picked;
}
