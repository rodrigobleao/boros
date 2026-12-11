import { type Card, isAmbiguousCardRef, resolveCardRef } from "@boros/shared";

/**
 * How the scheduler reads a dependency (HEART-141, ADR 0035): `dependsOn` may name a card by `#12`, `repo#12`, its id
 * or an old `AREA-N` id, and every dependency check resolves it to the same card. A reference that names no card, or a
 * bare `#12` that cards of two repositories have, resolves to nothing, with the reason.
 */
export type DependencyResolver = (ref: string) => Dependency;

/** The card a dependency names, or why it names none: no such card, or a bare `#12` of two repositories. */
export type Dependency =
  | { ok: true; card: Card }
  | { ok: false; kind: "unknown" | "ambiguous"; reason: string };

function isList(cards: readonly Card[] | ReadonlyMap<string, Card>): cards is readonly Card[] {
  return Array.isArray(cards);
}

/** The resolver over a project's cards (a list, or a map by id). */
export function dependencyResolver(cards: readonly Card[] | ReadonlyMap<string, Card>): DependencyResolver {
  const list = isList(cards) ? cards : [...cards.values()];
  // Ids first, then old ids: the common case needs no search.
  const direct = new Map<string, Card>();
  for (const c of list) if (c.alias && !direct.has(c.alias)) direct.set(c.alias, c);
  for (const c of list) direct.set(c.id, c);
  const resolve: DependencyResolver = (ref) => {
    const card = direct.get(ref);
    if (card) return { ok: true, card };
    const found = resolveCardRef(list, ref);
    if (found.ok) return found;
    return { ok: false, kind: isAmbiguousCardRef(list, ref) ? "ambiguous" : "unknown", reason: found.reason };
  };
  return resolve;
}

/** The id of the card a dependency names, or null when it names none (unknown or ambiguous). */
export function dependencyId(resolve: DependencyResolver, ref: string): string | null {
  const found = resolve(ref);
  return found.ok ? found.card.id : null;
}

/** A card's dependencies as the ids of the cards they name, once each; those naming no card are left out. */
export function dependencyIds(resolve: DependencyResolver, card: Card): string[] {
  const ids = card.dependsOn.map((d) => dependencyId(resolve, d)).filter((id): id is string => id !== null);
  return [...new Set(ids)];
}
