/**
 * Keeps each project's last loaded cards in the browser, so a reload shows the board before the heart answers
 * (FIX-59). Only the cards queries are kept, and they are forgotten with the session.
 */
import { Card } from "@boros/shared";
import type { QueryClient } from "@tanstack/react-query";

/** The part of `localStorage` used here. */
export type CardStorage = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">;

const PREFIX = "boros:cards:";

function keys(storage: CardStorage): string[] {
  return Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter(
    (k): k is string => k?.startsWith(PREFIX) ?? false,
  );
}

function stored(storage: CardStorage, key: string): Card[] | null {
  try {
    const parsed = Card.array().safeParse(JSON.parse(storage.getItem(key) ?? "null"));
    if (parsed.success) return parsed.data;
    console.warn(`boros: dropped ${key}, which does not hold cards: ${parsed.error.message}`);
  } catch (e) {
    console.warn(`boros: dropped ${key}, which could not be read`, e);
  }
  storage.removeItem(key);
  return null;
}

/** Puts the stored cards in the query cache, then stores every card list it receives. Returns how to stop. */
export function persistCards(qc: QueryClient, storage: CardStorage): () => void {
  // Kept in memory too, so a project opened later still has its cards at once.
  qc.setQueryDefaults(["cards"], { gcTime: Number.POSITIVE_INFINITY });
  for (const key of keys(storage)) {
    const cards = stored(storage, key);
    // Dated at the epoch: shown at once, and asked for again as soon as a screen uses them.
    if (cards) qc.setQueryData(["cards", key.slice(PREFIX.length)], cards, { updatedAt: 0 });
  }
  return qc.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    const [kind, project] = event.query.queryKey;
    if (kind !== "cards" || typeof project !== "string") return;
    try {
      storage.setItem(PREFIX + project, JSON.stringify(event.query.state.data));
    } catch (e) {
      console.warn(`boros: could not keep ${project}'s cards for the next reload`, e);
    }
  });
}

/** Removes every kept card list, from the browser and from the query cache. */
export function forgetCards(qc: QueryClient, storage: CardStorage): void {
  for (const key of keys(storage)) storage.removeItem(key);
  qc.removeQueries({ queryKey: ["cards"] });
}
