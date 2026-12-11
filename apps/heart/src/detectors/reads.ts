import type { CardStatus, LoggedEvent } from "@boros/shared";

/** A card's status change, as the detectors read it. */
export interface StatusChange {
  seq: number;
  at: string;
  project: string;
  card: string;
  to: CardStatus;
}

/** The events of the last `minutes` before `now`. */
export function within(events: readonly LoggedEvent[], now: Date, minutes: number): LoggedEvent[] {
  const since = new Date(now.getTime() - minutes * 60_000).toISOString();
  return events.filter((e) => e.at >= since);
}

/** The card status changes among `events`, to `to` when given. */
export function statusChanges(events: readonly LoggedEvent[], to?: CardStatus): StatusChange[] {
  const out: StatusChange[] = [];
  for (const e of events)
    if (e.kind === "card.status_changed" && e.card !== null && (to === undefined || e.data.to === to))
      out.push({ seq: e.seq, at: e.at, project: e.project, card: e.card, to: e.data.to });
  return out;
}

/** The events grouped by project, in their order. */
export function byProject<T extends { project: string }>(items: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const list = out.get(item.project) ?? [];
    list.push(item);
    out.set(item.project, list);
  }
  return out;
}

/** The distinct cards of `changes` (by project and id). */
export function distinctCards(changes: readonly StatusChange[]): string[] {
  return [...new Set(changes.map((c) => `${c.project}/${c.card}`))];
}
