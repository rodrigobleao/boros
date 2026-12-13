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

/**
 * `cards.stallMinutes` (HEART-66) became `supervision.stallMinutes` (HEART-122): an older settings file, or a patch
 * of the old shape, keeps its value there. A value already set under `supervision` wins.
 */
export function migrateStall(raw: unknown): unknown {
  if (!isObject(raw) || !isObject(raw.cards) || !("stallMinutes" in raw.cards)) return raw;
  const { stallMinutes, ...cards } = raw.cards;
  const supervision = isObject(raw.supervision) ? raw.supervision : {};
  const moved = "stallMinutes" in supervision ? supervision : { ...supervision, stallMinutes };
  return { ...raw, cards, supervision: moved };
}

/** Keys of the retired feast economy (Today we are feasting, boosts, reserves) that an older `feast` section may hold. */
const RETIRED_FEAST_KEYS = ["today", "boost", "boostUntil", "interactiveReserve", "weeklyReserve"];

/**
 * Self-consumption replaces Always Feasting (boros#78): an older settings file, or a patch of the old shape, with
 * `alwaysFeasting.enabled` keeps its choice as `selfConsumption.mode` (true → on, false → off). A mode set under
 * `selfConsumption` wins and is copied back to `alwaysFeasting.enabled`, so the two stay in step while both exist:
 * only the difference from the defaults is persisted, and a stale `enabled: false` left beside a mode turned back on
 * would otherwise bring the mode back to off at the next load. The retired `feast` keys (`today`, `boost`,
 * `boostUntil`, `interactiveReserve`, `weeklyReserve`) are dropped, so they load without error.
 */
export function migrateSelfConsumption(raw: unknown): unknown {
  if (!isObject(raw)) return raw;
  let out = raw;
  if (isObject(raw.feast) && RETIRED_FEAST_KEYS.some((k) => k in (raw.feast as object))) {
    const feast = Object.fromEntries(
      Object.entries(raw.feast).filter(([k]) => !RETIRED_FEAST_KEYS.includes(k)),
    );
    out = { ...out, feast };
  }
  const alwaysFeasting = isObject(raw.alwaysFeasting) ? raw.alwaysFeasting : undefined;
  const selfConsumption = isObject(raw.selfConsumption) ? raw.selfConsumption : undefined;
  const mode = selfConsumption?.mode;
  if (mode === "on" || mode === "off")
    return { ...out, alwaysFeasting: { ...alwaysFeasting, enabled: mode === "on" } };
  const enabled = alwaysFeasting?.enabled;
  if (typeof enabled !== "boolean") return out;
  return { ...out, selfConsumption: { ...selfConsumption, mode: enabled ? "on" : "off" } };
}
