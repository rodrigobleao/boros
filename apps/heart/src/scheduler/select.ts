import type { Card } from "@boros/shared";
import { anyOverlap, parseScope, type Scope } from "./scope";

export interface SchedulingInput {
  cards: Card[];
  /** Contracts that consumers may rely on, e.g. "contract:auth-api@v1" (see frozenContracts). */
  frozenContracts: Set<string>;
  /** Write scopes currently leased by running cards. */
  leased: Scope[];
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

/** Selection order (decision 22): critical bugs → critical path → lowest version → oldest. */
export function orderReady(ready: Card[], all: Card[]): Card[] {
  const weight = new Map(ready.map((c) => [c.id, unblockCount(c, all)]));
  return [...ready].sort((a, b) => {
    const crit =
      Number(b.type === "fix" && b.priorityCritical) - Number(a.type === "fix" && a.priorityCritical);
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

/**
 * Pick up to `slots` cards that can start now: in queue order, skipping any whose write scope overlaps
 * a running card or a card already picked. These are, by construction, mutually independent.
 */
export function pickBatch(
  input: SchedulingInput,
  slots: number,
  filter: (c: Card) => boolean = () => true,
): Card[] {
  const picked: Card[] = [];
  const taken: Scope[] = [...input.leased];
  for (const card of readyQueue(input)) {
    if (picked.length >= slots) break;
    if (!filter(card)) continue;
    const scopes = scopesOf(card);
    if (anyOverlap(scopes, taken)) continue;
    picked.push(card);
    taken.push(...scopes);
  }
  return picked;
}
