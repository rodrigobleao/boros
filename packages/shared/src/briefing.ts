/**
 * The event-based briefing (boros#798): what happened since the user was last here, built from the event log and
 * live state, never from chat memory. The heart gathers the events and the live card counts; this module only
 * shapes them, so the answer to "how are we doing?" always carries the time it was read.
 */

/** The part of an event the briefing reads. */
export interface BriefingEvent {
  /** ISO time the event was appended. */
  at: string;
  kind: string;
  /** The card (`repo#<number>`), project or system the event is about; "" for a system event. */
  subject: string;
}

/** Live counts of the cards of a project, read from the card cache when the briefing is asked for. */
export type BriefingCardCounts = Readonly<Record<string, number>>;

export interface Briefing {
  /** When the briefing was read: the moment its numbers are true. Always shown with the answer. */
  at: string;
  /** Start of the window the events cover; null when nothing says when the user was last here. */
  since: string | null;
  /** Whether the user was away at least the absence threshold (`notifications.absenceMinutes`) before `at`. */
  away: boolean;
  /** Whole minutes between `since` and `at`; null without `since`. */
  awayMinutes: number | null;
  /** Events in the window, by kind, most frequent first. */
  events: ReadonlyArray<{ kind: string; count: number }>;
  /** Cards merged in the window, in order, without repeats. */
  merged: ReadonlyArray<string>;
  /** Cards that blocked in the window and have not left that state since, in order. */
  blocked: ReadonlyArray<string>;
  /** Live card counts by status, as of `at`. */
  cards: BriefingCardCounts;
}

export interface BriefingInput {
  now: Date;
  /** When the user was last here (last message or app visit); null when unknown. */
  lastSeenAt: string | null;
  /** The setting `notifications.absenceMinutes`. */
  absenceMinutes: number;
  /** Events appended since `lastSeenAt` (all of them when it is null), in any order. */
  events: ReadonlyArray<BriefingEvent>;
  cards: BriefingCardCounts;
  /** Status changes of cards in the window, to find which cards are still blocked; defaults to none. */
  statusChanges?: ReadonlyArray<{ at: string; subject: string; to: string }>;
}

const MINUTE_MS = 60_000;

/** Builds the briefing from the events and live counts given; pure, so it is tested without a heart. */
export function buildBriefing(input: BriefingInput): Briefing {
  const nowMs = input.now.getTime();
  const sinceMs = input.lastSeenAt === null ? Number.NaN : Date.parse(input.lastSeenAt);
  const known = Number.isFinite(sinceMs);
  const awayMinutes = known ? Math.max(0, Math.floor((nowMs - sinceMs) / MINUTE_MS)) : null;
  const inWindow = input.events
    .filter((e) => !known || Date.parse(e.at) >= sinceMs)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  const counts = new Map<string, number>();
  for (const e of inWindow) counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1);
  const events = [...counts]
    .map(([kind, count]) => ({ kind, count }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));

  const merged = [...new Set(inWindow.filter((e) => e.kind === "card.merged").map((e) => e.subject))];

  const last = new Map<string, string>();
  for (const c of [...(input.statusChanges ?? [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    if (!known || Date.parse(c.at) >= sinceMs) last.set(c.subject, c.to);
  }
  const blocked = [...last].filter(([, to]) => to === "blocked").map(([subject]) => subject);

  return {
    at: input.now.toISOString(),
    since: known ? (input.lastSeenAt as string) : null,
    away: awayMinutes !== null && awayMinutes >= input.absenceMinutes,
    awayMinutes,
    events,
    merged,
    blocked,
    cards: input.cards,
  };
}

/** The briefing as the lines a head or the app shows; the first line always names the time it was read. */
export function renderBriefing(b: Briefing): string {
  const lines = [`Status as of ${b.at}${b.since ? ` (since ${b.since})` : ""}`];
  const counts = Object.entries(b.cards)
    .map(([status, n]) => `${n} ${status}`)
    .join(", ");
  lines.push(`Cards now: ${counts || "none"}`);
  if (b.merged.length > 0) lines.push(`Merged: ${b.merged.join(", ")}`);
  if (b.blocked.length > 0) lines.push(`Blocked: ${b.blocked.join(", ")}`);
  const top = b.events.slice(0, 5).map((e) => `${e.count} ${e.kind}`);
  if (top.length > 0) lines.push(`Events: ${top.join(", ")}`);
  return lines.join("\n");
}
