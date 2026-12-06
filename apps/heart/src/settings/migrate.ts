/** The old notification priorities and the level each one became (ADR 0026). */
const LEVEL_OF: Record<string, string> = { low: "passive", medium: "active", high: "time_sensitive" };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A user's settings override written by an older boros, brought to the current schema: notification priorities
 * become levels (low→passive, medium→active, high→time_sensitive); the per-period push table and the sleep summary
 * are gone, since the level alone says when an event pushes and the digest replaced the summary.
 */
export function migrateOverride(raw: unknown): unknown {
  if (!isObject(raw) || !isObject(raw.notifications)) return raw;
  const { push: _push, summaryOnSleepEnd: _summary, ...notifications } = raw.notifications;
  if (isObject(notifications.events))
    notifications.events = Object.fromEntries(
      Object.entries(notifications.events).map(([event, value]) => [
        event,
        typeof value === "string" ? (LEVEL_OF[value] ?? value) : value,
      ]),
    );
  return { ...raw, notifications };
}
