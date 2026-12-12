import type { EventName, RuntimeId, Settings, UsageSnapshot } from "@boros/shared";
import type { Db } from "../db/database";
import type { RoleSpend, SpendAlarmFacts, SpendRateDeps, SpendReading } from "../detectors";
import type { Heart } from "../heart";
import type { StartLimiter } from "../sessions/start-limiter";

export interface SpendAlarmDeps {
  db: Db;
  now: () => Date;
  settings: () => Settings["spend"]["alarm"];
  /** The runtimes' quota windows as they stand now. */
  usage: () => UsageSnapshot[];
  limiter: StartLimiter;
  notify: (event: EventName, title: string, body: string) => void;
  /** Wake a project's head (or the global chat for null) with the facts. */
  wake: (project: string | null, brief: string) => void;
  log?: (message: string) => void;
}

const MINUTE = 60_000;

/**
 * The spend-rate alarm's heart side (HEART-168): what sessions that are not fangs spent, read from the usage ledger
 * (llm_calls joined to their sessions) and the stored quota readings, and what boros does when the alarm fires: one
 * time-sensitive heart.problem, a pause of new sessions that are not fangs or chats in the start limiter, and the
 * head woken with the facts. The detector (detectors/spend-rate.ts) decides when.
 */
export class SpendAlarm {
  constructor(private readonly d: SpendAlarmDeps) {}

  /** The detector's deps. */
  deps(): SpendRateDeps {
    return {
      limits: () => this.d.settings(),
      read: (now, since) => this.read(now, since),
      paused: () => this.d.limiter.paused() !== null,
      fire: (facts) => this.fire(facts),
      noted: (reading, now) =>
        this.d.limiter.noteSpend({
          at: now.toISOString(),
          windowPoints: reading.windowPoints,
          minutes: this.d.settings().minutes,
          topRole: reading.roles[0] ? { role: reading.roles[0].role, usd: reading.roles[0].usd } : null,
        }),
    };
  }

  read(now: Date, since: { windowSince: Date; roleSince: Date }): SpendReading {
    let windowPoints: number | null = null;
    let windowPct: number | null = null;
    for (const snapshot of this.d.usage()) {
      const pct = snapshot.session.usedPct;
      const resetsAt = snapshot.session.resetsAt;
      if (pct === null || !resetsAt) continue;
      windowPct = Math.max(windowPct ?? 0, pct);
      const base = this.windowAt(snapshot.runtime, resetsAt, since.windowSince);
      if (base === null) continue;
      const rise = Math.max(0, pct - base);
      const points = rise * this.nonFangShare(snapshot.runtime, since.windowSince, now);
      windowPoints = Math.max(windowPoints ?? 0, points);
    }
    return { windowPoints, windowPct, roles: this.roles(since.roleSince, now) };
  }

  /**
   * The window's use (percent) at `since`: the last reading of the same window at or before it, else the first one
   * after it. Null when the window has no stored reading.
   */
  private windowAt(runtime: RuntimeId, resetsAt: string, since: Date): number | null {
    const at = since.toISOString();
    const before = this.d.db.get<{ used: number }>(
      `SELECT session_used AS used FROM usage
       WHERE runtime = ? AND at <= ? AND session_resets_at = ? AND session_used IS NOT NULL
       ORDER BY at DESC, rowid DESC LIMIT 1`,
      runtime,
      at,
      resetsAt,
    );
    const row =
      before ??
      this.d.db.get<{ used: number }>(
        `SELECT session_used AS used FROM usage
         WHERE runtime = ? AND at > ? AND session_resets_at = ? AND session_used IS NOT NULL
         ORDER BY at ASC, rowid ASC LIMIT 1`,
        runtime,
        at,
        resetsAt,
      );
    return row ? row.used * 100 : null;
  }

  /** The share of the runtime's known cost since `since` that sessions that are not fangs spent; 0 when none known. */
  private nonFangShare(runtime: RuntimeId, since: Date, now: Date): number {
    const row = this.d.db.get<{ total: number | null; other: number | null }>(
      `SELECT SUM(l.cost_usd) AS total,
              SUM(CASE WHEN s.kind IS NOT NULL AND s.kind != 'fang' THEN l.cost_usd END) AS other
       FROM llm_calls l LEFT JOIN sessions s ON s.id = l.session_id
       WHERE l.runtime = ? AND l.at >= ? AND l.at <= ?`,
      runtime,
      since.toISOString(),
      now.toISOString(),
    );
    const total = row?.total ?? 0;
    return total > 0 ? Math.min(1, (row?.other ?? 0) / total) : 0;
  }

  /** What each role of sessions that are not fangs spent since `since`, most first. */
  private roles(since: Date, now: Date): RoleSpend[] {
    const rows = this.d.db.all<{
      role: string;
      project: string | null;
      card: string | null;
      session: string;
      usd: number | null;
    }>(
      `SELECT s.role AS role, s.project AS project, s.card_id AS card, s.id AS session, SUM(l.cost_usd) AS usd
       FROM llm_calls l JOIN sessions s ON s.id = l.session_id
       WHERE l.at >= ? AND l.at <= ? AND s.kind != 'fang'
       GROUP BY s.id`,
      since.toISOString(),
      now.toISOString(),
    );
    const by = new Map<
      string,
      { usd: number; sessions: number; cards: Map<string, number>; projects: Set<string> }
    >();
    for (const r of rows) {
      const usd = r.usd ?? 0;
      const role = by.get(r.role) ?? { usd: 0, sessions: 0, cards: new Map(), projects: new Set() };
      by.set(r.role, role);
      role.usd += usd;
      role.sessions += 1;
      if (r.card) role.cards.set(r.card, (role.cards.get(r.card) ?? 0) + usd);
      if (r.project) role.projects.add(r.project);
    }
    return [...by.entries()]
      .map(([role, v]) => ({
        role,
        usd: v.usd,
        sessions: v.sessions,
        cards: [...v.cards.entries()].sort((a, b) => b[1] - a[1]).map(([card]) => card),
        projects: [...v.projects].sort(),
      }))
      .sort((a, b) => b.usd - a.usd);
  }

  /** The alarm fires: pause, notify once, wake the heads of the projects that spent. */
  fire(facts: SpendAlarmFacts): void {
    const cool = this.d.settings().coolMinutes;
    const now = this.d.now();
    const until = new Date(now.getTime() + cool * MINUTE).toISOString();
    const reason = `Spend alarm: ${facts.reasons.join("; ")}.`;
    this.d.limiter.pause({
      since: now.toISOString(),
      until,
      reason,
      kept: () => this.d.settings().keep,
    });
    const top = facts.top.map(roleLine).join("; ") || "no role spent in the last hour";
    this.d.log?.(`spend alarm: ${facts.reasons.join("; ")}; top: ${top}`);
    this.d.notify(
      "heart.problem",
      "Spend alarm: new sessions that are not fangs are paused",
      `Paused until ${until.slice(11, 16)} UTC (running ones finish). ${facts.reasons.join("; ")}. Top: ${top}`.slice(
        0,
        300,
      ),
    );
    const brief = spendBrief(facts, until);
    const projects = [...new Set(facts.top.flatMap((r) => r.projects))];
    if (projects.length === 0) this.d.wake(null, brief);
    for (const project of projects) this.d.wake(project, brief);
  }
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

function roleLine(r: RoleSpend): string {
  const cards = r.cards.length > 0 ? `, cards ${r.cards.slice(0, 5).join(", ")}` : "";
  return `${r.role} $${round(r.usd)} (${r.sessions} sessions${cards})`;
}

/** What the head hears when the alarm fires: the facts, what boros did and how the pause ends. */
export function spendBrief(facts: SpendAlarmFacts, until: string): string {
  const window =
    facts.windowPoints === null
      ? "unknown"
      : `+${round(facts.windowPoints)} points in ${facts.minutes} minutes from sessions that are not fangs (now ${facts.windowPct === null ? "unknown" : `${round(facts.windowPct)}%`})`;
  return [
    "## Spend alarm (HEART-168)",
    `Why: ${facts.reasons.join("; ")}.`,
    `Session window: ${window}.`,
    "Top roles in the last hour:",
    ...(facts.top.length > 0 ? facts.top.map((r) => `- ${roleLine(r)}`) : ["- none"]),
    `boros paused new sessions that are not fangs or chats until ${until} (running ones finish; fangs and chats still start). The pause lifts by itself then, unless spend.alarm.keep is on in the settings. Look at what spent and stop or fix it; ask the user to set spend.alarm.keep if the pause must stay.`,
  ].join("\n");
}

/**
 * Wake a project's head with the alarm's brief: a turn of its live (or revived) head chat, or a note in its chat when
 * none is open or the turn fails. Never throws.
 */
export function wakeHeadWith(heart: Heart, project: string | null, brief: string): void {
  const id = heart.borosHeadId(project);
  const known = id ? heart.sessions.get(id) : undefined;
  if (!id || known?.kind !== "head" || known.chat?.archivedAt) {
    heart.noteForHead(project, brief);
    return;
  }
  const run = async () => {
    const info = heart.sessions.isLive(id) ? known : heart.reviveChat(id);
    await heart.headTurn(info, brief, "heart");
  };
  void run().catch((e: unknown) => {
    heart.noteForHead(project, brief);
    heart.d.log?.warn(
      `spend alarm: could not wake ${project ?? "the global"} head: ${e instanceof Error ? e.message : String(e)}`,
    );
  });
}
