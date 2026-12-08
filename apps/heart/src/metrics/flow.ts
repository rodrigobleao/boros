import { Card, type FlowDuration, type FlowMetrics, type FlowShare } from "@boros/shared";
import type { Db } from "../db/database";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Days of history the metrics cover. */
const WINDOW_DAYS = 7;

/** What the user did to a card with a tap, which leaves no message behind. */
export type UserTap = "approval" | "retry" | "answer";

const CardFacts = Card.pick({
  id: true,
  type: true,
  status: true,
  title: true,
  description: true,
  acceptance: true,
  dependsOn: true,
  createdAt: true,
});
type CardFacts = ReturnType<typeof CardFacts.parse>;

/** Keys of a project's taps in the key-value table: `<prefix><card>/<instant>/<tap>`. */
const tapPrefix = (project: string) => `flow.tap:${project}/`;

/** Remember a user's tap on a card, and when: the approval wait and the unattended share need it. */
export function recordUserTap(db: Db, project: string, card: string, tap: UserTap, at: Date): void {
  db.kvSet(`${tapPrefix(project)}${card}/${at.toISOString()}/${tap}`, tap);
}

function userTaps(db: Db, project: string): Array<{ card: string; at: string; tap: string }> {
  const prefix = tapPrefix(project);
  return db
    .all<{ key: string }>("SELECT key FROM kv WHERE substr(key, 1, ?) = ?", prefix.length, prefix)
    .map((r) => {
      const [card = "", at = "", tap = ""] = r.key.slice(prefix.length).split("/");
      return { card, at, tap };
    })
    .sort((a, b) => a.at.localeCompare(b.at));
}

const share = (count: number, total: number): FlowShare => ({
  rate: total > 0 ? count / total : null,
  count,
  total,
});

function median(values: number[]): FlowDuration {
  const sorted = [...values].sort((a, b) => a - b);
  const low = sorted[Math.floor((sorted.length - 1) / 2)];
  const high = sorted[Math.ceil((sorted.length - 1) / 2)];
  return {
    medianMs: low === undefined || high === undefined ? null : (low + high) / 2,
    samples: sorted.length,
  };
}

/** Whether a fix card points at `id`, as a dependency or by name. */
function names(fix: CardFacts, id: string): boolean {
  if (fix.dependsOn.includes(id)) return true;
  const text = [fix.title, fix.description ?? "", ...fix.acceptance].join("\n");
  // Card ids are letters, digits and a hyphen (the schema), so they are safe in a pattern.
  return new RegExp(`\\b${id}\\b`).test(text);
}

/**
 * A project's flow over the 7 days up to `now`, read from what boros already records: sessions and their messages,
 * the digest's merge log, notifications, the card cache and the user's taps.
 */
export function flowMetrics(db: Db, project: string, now: Date): FlowMetrics {
  const since = new Date(now.getTime() - WINDOW_DAYS * DAY).toISOString();
  const until = now.toISOString();

  const cards = new Map<string, CardFacts>();
  for (const row of db.all<{ json: string }>("SELECT json FROM cards WHERE project = ?", project)) {
    const card = CardFacts.safeParse(JSON.parse(row.json));
    if (card.success) cards.set(card.data.id, card.data);
  }

  const agentSessions = db.all<{ card_id: string; started_at: string; ended_at: string | null }>(
    "SELECT card_id, started_at, ended_at FROM sessions WHERE project = ? AND card_id IS NOT NULL AND kind IN ('fang', 'rescue')",
    project,
  );
  const worked = new Set(agentSessions.map((s) => s.card_id));
  const ran = new Set(
    agentSessions
      .filter((s) => s.started_at <= until && (s.ended_at === null || s.ended_at >= since))
      .map((s) => s.card_id),
  );

  const everMerged = db.all<{ ref: string; created_at: string }>(
    "SELECT ref, created_at FROM digest_items WHERE project = ? AND kind = 'merged'",
    project,
  );
  const merged = everMerged.filter(
    (m) => worked.has(m.ref) && m.created_at >= since && m.created_at <= until,
  );
  const mergedIds = new Set(everMerged.map((m) => m.ref));
  const dropped = [...ran].filter((id) => {
    const status = cards.get(id)?.status;
    return !mergedIds.has(id) && (status === "blocked" || status === "cancelled");
  });

  /** When boros notified `event` about a card: its title starts with the card's id. */
  const notified = (event: string, url: string, card: string): string[] =>
    db
      .all<{ at: string }>(
        `SELECT at FROM notifications WHERE event = ? AND url = ?
           AND (substr(title, 1, ?) = ? OR substr(title, 1, ?) = ?) ORDER BY at`,
        event,
        url,
        card.length + 1,
        `${card}:`,
        card.length + 1,
        `${card} `,
      )
      .map((r) => r.at);
  const approvalRequests = (card: string) => notified("card.high_risk_approval", `/p/${project}/board`, card);

  const taps = userTaps(db, project);
  const messaged = new Set(
    db
      .all<{ card_id: string }>(
        `SELECT DISTINCT s.card_id FROM sessions s JOIN messages m ON m.session_id = s.id
         WHERE s.project = ? AND s.card_id IS NOT NULL AND s.kind IN ('fang', 'rescue') AND m.role = 'user'`,
        project,
      )
      .map((r) => r.card_id),
  );
  const attended = (card: string) =>
    messaged.has(card) || taps.some((t) => t.card === card) || approvalRequests(card).length > 0;

  const rounds = merged.reduce(
    (sum, m) => sum + notified("card.review_changes", `/p/${project}`, m.ref).length,
    0,
  );

  const leadTimes = merged.flatMap((m) => {
    const ms = Date.parse(m.created_at) - Date.parse(cards.get(m.ref)?.createdAt ?? "");
    return Number.isFinite(ms) && ms >= 0 ? [ms] : [];
  });

  const approvals = taps.filter((t) => t.tap === "approval");
  const waits = approvals
    .filter((a) => a.at >= since && a.at <= until)
    .flatMap((a) => {
      // The first request since the card's previous approval: boros may ask again after a restart.
      const previous = approvals.filter((p) => p.card === a.card && p.at < a.at).at(-1)?.at ?? "";
      const asked = approvalRequests(a.card).find((at) => at > previous && at <= a.at);
      return asked ? [Date.parse(a.at) - Date.parse(asked)] : [];
    });

  const fixes = [...cards.values()].filter((c) => c.type === "fix" && c.status !== "cancelled");
  const failed = merged.filter((m) =>
    fixes.some(
      (f) => f.id !== m.ref && Date.parse(f.createdAt) > Date.parse(m.created_at) && names(f, m.ref),
    ),
  );

  return {
    project,
    since,
    until,
    mergeRate: share(merged.length, merged.length + dropped.length),
    fixRounds: {
      average: merged.length > 0 ? rounds / merged.length : null,
      rounds,
      cards: merged.length,
    },
    unattended: share(merged.filter((m) => !attended(m.ref)).length, merged.length),
    leadTime: median(leadTimes),
    approvalWait: median(waits),
    changeFail: share(failed.length, merged.length),
  };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function duration(ms: number): string {
  if (ms < HOUR) return `${Math.round(ms / MINUTE)} min`;
  if (ms < DAY) return `${(ms / HOUR).toFixed(1)} h`;
  return `${(ms / DAY).toFixed(1)} d`;
}

/** The numbers as lines of text, each with its denominator; none when the week has nothing to measure. */
export function flowText(m: FlowMetrics): string[] {
  if (m.mergeRate.total === 0 && m.approvalWait.samples === 0) return [];
  const percent = (s: FlowShare, of: string) =>
    `${s.rate === null ? "n/a" : `${Math.round(s.rate * 100)}%`} (${s.count} of ${s.total} ${of})`;
  const middle = (d: FlowDuration, of: string) =>
    `${d.medianMs === null ? "n/a" : `${duration(d.medianMs)} median`} (${plural(d.samples, of)})`;
  const { average, rounds, cards } = m.fixRounds;
  return [
    `merge rate ${percent(m.mergeRate, "cards")}`,
    `fix rounds ${average === null ? "n/a" : `${average.toFixed(1)} per card`} (${plural(rounds, "round")}, ${plural(cards, "merged card")})`,
    `unattended ${percent(m.unattended, "merged cards")}`,
    `lead time ${middle(m.leadTime, "merged card")}`,
    `approval wait ${middle(m.approvalWait, "approval")}`,
    `change fail rate ${percent(m.changeFail, "merged cards")}`,
  ];
}
