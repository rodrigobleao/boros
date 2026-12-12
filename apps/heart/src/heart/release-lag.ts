import { BOROS_SLUG, type OpenSignal } from "@boros/shared";
import type { Heart } from "../heart";
import type { ReleaseLag } from "../update/updater";

/** How long the heart may run an older release than the newest, outside a drain, before boros alarms (HEART-159). */
export const RELEASE_LAG_MS = 60 * 60_000;
/** The incidents' detector name: one incident per newest tag the heart lags behind. */
export const RELEASE_LAG_DETECTOR = "release-lag";
/** The newest tag boros already alarmed about, so a restart or the next check never alarms twice. */
const ALERTED_KEY = "update.releaseLagAlerted";
/** The newest tag whose incident is open, so it is cleared once the heart runs it (or newer). */
const OPEN_KEY = "update.releaseLagOpen";

/**
 * Whether `lag` is due an alarm: the heart has run an older release than the newest for more than an hour, no drain
 * is under way (a drain is the move itself), and boros has not alarmed about that tag yet.
 */
export function lagAlarmDue(
  lag: ReleaseLag | null,
  o: { now: number; draining: boolean; alerted: string | null },
): boolean {
  if (!lag || o.draining) return false;
  if (o.alerted === lag.newest) return false;
  return o.now - lag.since > RELEASE_LAG_MS;
}

/** The signal of the incident for a heart lagging behind `lag.newest`. */
export function lagSignal(lag: ReleaseLag, at: string): OpenSignal {
  const running = lag.running ?? "a checkout on no tag";
  const minutes = Math.round((Date.parse(at) - lag.since) / 60_000);
  return {
    detector: RELEASE_LAG_DETECTOR,
    key: lag.newest,
    project: BOROS_SLUG,
    card: null,
    severity: "critical",
    summary: `The heart still runs ${running}, ${minutes} min after release ${lag.newest} came out, and no update is under way.`,
    evidence: {
      events: [],
      facts: { running: lag.running, newest: lag.newest, since: new Date(lag.since).toISOString() },
    },
    openedAt: at,
    seenAt: at,
  };
}

/**
 * One check of the release lag (run from the heart's lag timer): the first time the heart has lagged behind a tag for
 * more than an hour outside a drain, one incident is opened for that tag and the user is alerted once; once the heart
 * runs that tag or a newer one, the incident's quiet time starts. Never throws.
 */
export async function checkReleaseLag(heart: Heart): Promise<void> {
  try {
    const lag = await heart.updater.releaseLag();
    const db = heart.d.db;
    const open = db.kvGet(OPEN_KEY) || null;
    const at = heart.now();
    if (open && lag?.newest !== open) {
      // The heart moved on (or a newer tag replaced the one it lagged behind): that incident goes quiet.
      const signal = lagSignal({ running: null, newest: open, since: at.getTime() }, at.toISOString());
      heart.incidents.follow({ raised: [], cleared: [signal] }, []);
      db.kvSet(OPEN_KEY, "");
    }
    const alerted = db.kvGet(ALERTED_KEY) || null;
    if (!lag || !lagAlarmDue(lag, { now: at.getTime(), draining: heart.updater.holding(), alerted })) return;
    db.kvSet(ALERTED_KEY, lag.newest);
    const signal = lagSignal(lag, at.toISOString());
    heart.incidents.follow({ raised: [signal], cleared: [] }, []);
    db.kvSet(OPEN_KEY, lag.newest);
    void heart.notifier
      .emit(
        "heart.problem",
        `boros is behind release ${lag.newest}`,
        signal.summary,
        `/p/${BOROS_SLUG}/board`,
      )
      .catch(() => {});
  } catch (e) {
    heart.problem(e, "the release lag check");
  }
}
