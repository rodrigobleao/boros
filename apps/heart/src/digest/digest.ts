import {
  type Card,
  type Decision,
  DIGEST_KINDS,
  type Digest,
  type DigestDay,
  type DigestItem,
  type DigestKind,
  type DigestSweep,
  type DigestVerb,
  type FlowMetrics,
  type Settings,
  type UndoEntry,
} from "@boros/shared";
import type { Db } from "../db/database";
import { flowMetrics, flowText, recordUserTap, type UserTap } from "../metrics/flow";
import { periodAt } from "../notifications/route";

/** What a project's digest is built from, read fresh each time. */
export interface DigestSources {
  /** Provisional decisions nobody swapped. */
  decisions: Decision[];
  /** Undo log entries not undone yet. */
  actions: UndoEntry[];
  /** Blocked cards (failures) and cards waiting for the user (parked), each with why. */
  stuck: Array<{ card: Card; why: string }>;
  /** Why Ready cards did not run. */
  idle: string[];
  /** One line per runtime. */
  quota: string[];
  /** Flaky tests quarantined now (FIX-139); absent: none. */
  quarantine?: Array<{
    repo: string;
    test: string;
    owner: string | null;
    expiresAt: string;
    failures: number;
  }>;
  /** The sweep ledger's open items and metrics (HEART-126); absent: no sweep section. */
  sweep?: DigestSweep;
}

export interface DigestDeps {
  db: Db;
  settings: () => Settings["notifications"];
  projects: () => string[];
  sources: (project: string) => Promise<DigestSources>;
  /** Send a project's digest to the user (a notification of event digest.ready). */
  send: (project: string, title: string, body: string, url: string) => void;
  now: () => Date;
  /**
   * Days an open routine item (merged, action, note) stays before it expires (notifications.routineExpiryDays,
   * HEART-80); absent: routine items never expire.
   */
  routineExpiryDays?: () => number;
}

interface ItemRow {
  seq: number;
  project: string;
  kind: DigestKind;
  ref: string;
  card_id: string | null;
  title: string;
  detail: string;
  created_at: string;
}

interface Current {
  kind: DigestKind;
  ref: string;
  card: string | null;
  title: string;
  detail: string;
}

/** Statuses whose cards wait for the user. */
const PARKED = new Set<Card["status"]>(["needs_decision", "awaiting_approval"]);
/**
 * Refs of automatic budget extensions: actions recorded when they happen, not read from the undo log, so a sync
 * never resolves them and there is nothing to undo.
 */
const EXTENSION_REF = "budget:";
/**
 * Refs of boros's own releases (HEART-110): a promotion to stable (an action, undone from the digest) or a major
 * release (a note). Recorded when they happen, like budget extensions: a sync never resolves them.
 */
export const RELEASE_REF = "release:";
/** Refs a sync leaves alone: recorded when they happen, never read from the undo log. */
/** Refs of quarantined flaky tests (FIX-139): notes synced from the CI record, resolved when the test leaves it. */
export const QUARANTINE_REF = "quarantine:";
/** Refs of cards an interview kept in the backlog (FIX-51): notes, recorded when it happens. */
const KEPT_REF = "kept:";
const recorded = (ref: string) => ref.startsWith(EXTENSION_REF) || ref.startsWith(RELEASE_REF);
/** Kinds of routine items: they expire after notifications.routineExpiryDays (HEART-80); the others never do. */
export const ROUTINE_KINDS = ["merged", "action", "note"] as const satisfies readonly DigestKind[];
const DAY_MS = 24 * 60 * 60 * 1000;
/** Days of rates a digest shows. */
const STAT_DAYS = 7;

/** A local calendar day, YYYY-MM-DD. */
export function localDay(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/**
 * Each project's digest (ADR 0026): an inbox of what boros did or decided without waiting for the user, persisted so
 * it survives a restart, sent once a day when there is something new, and emptied item by item as the user
 * acknowledges, accepts, swaps or undoes.
 */
export class DigestService {
  constructor(private readonly d: DigestDeps) {}

  /** A merged card goes in the next digest, collapsed with the others into one line. */
  recordMerged(project: string, card: Pick<Card, "id" | "title">): void {
    this.d.db.run(
      `INSERT INTO digest_items (project, kind, ref, card_id, title, detail, created_at) VALUES (?, 'merged', ?, ?, ?, '', ?)
       ON CONFLICT(project, kind, ref) DO NOTHING`,
      project,
      card.id,
      card.id,
      card.title,
      this.d.now().toISOString(),
    );
  }

  /** Cards recorded as merged between two instants (ISO), oldest first: what a run summary lists (UI-35). */
  mergedBetween(project: string, since: string, until: string): Array<{ card: string; title: string }> {
    return this.d.db
      .all<{ ref: string; title: string }>(
        "SELECT ref, title FROM digest_items WHERE project = ? AND kind = 'merged' AND created_at >= ? AND created_at <= ? ORDER BY created_at, seq",
        project,
        since,
        until,
      )
      .map((r) => ({ card: r.ref, title: r.title }));
  }

  /** A token budget extended without asking: it stays in the inbox until the user acknowledges it. */
  recordExtension(project: string, card: Pick<Card, "id">, detail: string): void {
    this.d.db.run(
      `INSERT INTO digest_items (project, kind, ref, card_id, title, detail, created_at) VALUES (?, 'action', ?, ?, ?, ?, ?)
       ON CONFLICT(project, kind, ref) DO UPDATE SET detail = excluded.detail, created_at = excluded.created_at, acknowledged_at = NULL, expired_at = NULL, resolved = 0`,
      project,
      `${EXTENSION_REF}${card.id}`,
      card.id,
      `${card.id}: token budget extended automatically`,
      detail,
      this.d.now().toISOString(),
    );
  }

  /**
   * A release of boros the user should know about (HEART-110): a promotion to stable, which they may undo, or a major
   * release (or its request), which only informs. One item per tag and kind.
   */
  recordRelease(
    project: string,
    release: { tag: string; title: string; detail: string; undoable: boolean },
  ): void {
    this.d.db.run(
      `INSERT INTO digest_items (project, kind, ref, card_id, title, detail, created_at) VALUES (?, ?, ?, NULL, ?, ?, ?)
       ON CONFLICT(project, kind, ref) DO UPDATE SET title = excluded.title, detail = excluded.detail, created_at = excluded.created_at, acknowledged_at = NULL, expired_at = NULL, resolved = 0`,
      project,
      release.undoable ? "action" : "note",
      `${RELEASE_REF}${release.tag}`,
      release.title,
      release.detail,
      this.d.now().toISOString(),
    );
  }

  /** A card its interview kept in the backlog, and why. Kept again, it comes back to the inbox. */
  recordKept(project: string, card: Pick<Card, "id" | "title">, why: string): void {
    this.d.db.run(
      `INSERT INTO digest_items (project, kind, ref, card_id, title, detail, created_at) VALUES (?, 'note', ?, ?, ?, ?, ?)
       ON CONFLICT(project, kind, ref) DO UPDATE SET title = excluded.title, detail = excluded.detail, created_at = excluded.created_at, acknowledged_at = NULL, expired_at = NULL, resolved = 0`,
      project,
      `${KEPT_REF}${card.id}`,
      card.id,
      `${card.id} ${card.title}: kept in the backlog`,
      why,
      this.d.now().toISOString(),
    );
  }

  /** Whether the card was recorded as kept in the backlog at or after `since` (ISO). */
  keptSince(project: string, card: string, since: string): boolean {
    return (
      this.d.db.get<{ ref: string }>(
        "SELECT ref FROM digest_items WHERE project = ? AND kind = 'note' AND ref = ? AND created_at >= ?",
        project,
        `${KEPT_REF}${card}`,
        since,
      ) !== undefined
    );
  }

  /**
   * Something boros did once that the user should know about (ADR 0037: a project's labels moved to GitHub fields).
   * One item per `ref`: recording the same ref again changes nothing.
   */
  recordNote(project: string, note: { ref: string; title: string; detail: string }): void {
    this.d.db.run(
      `INSERT INTO digest_items (project, kind, ref, card_id, title, detail, created_at) VALUES (?, 'note', ?, NULL, ?, ?, ?)
       ON CONFLICT(project, kind, ref) DO NOTHING`,
      project,
      note.ref,
      note.title,
      note.detail,
      this.d.now().toISOString(),
    );
  }

  /**
   * Bring the inbox up to date with its sources: new decisions, actions, failures and parked cards become items; an
   * item whose cause went away (accepted elsewhere, undone, the card moved on) leaves the inbox by itself, and comes
   * back as new if its cause returns.
   */
  async sync(project: string): Promise<DigestSources> {
    const sources = await this.d.sources(project);
    const current: Current[] = [
      ...sources.decisions.map((x) => ({
        kind: "decision" as const,
        ref: x.id,
        card: x.card,
        title: `${x.id} · ${x.card}: ${x.question}`,
        detail: `${x.choice}${x.rationale ? ` — ${x.rationale}` : ""} (confidence ${x.confidence}, ${x.door} door)`,
      })),
      ...sources.actions.map((x) => ({
        kind: "action" as const,
        ref: x.id,
        card: x.card,
        title: `${x.id} · ${x.card}: ${x.action}`,
        detail: x.summary,
      })),
      ...sources.stuck.map(({ card, why }) => ({
        kind: PARKED.has(card.status) ? ("parked" as const) : ("failure" as const),
        ref: card.id,
        card: card.id,
        title: `${card.id} ${card.title} (${card.status})`,
        detail: why,
      })),
      ...(sources.quarantine ?? []).map((q) => ({
        kind: "note" as const,
        ref: `${QUARANTINE_REF}${q.repo}:${q.test}`,
        card: q.owner,
        title: `Quarantined flaky test ${q.test} (${q.repo})`,
        detail: `Until ${q.expiresAt.slice(0, 10)}, owned by ${q.owner ?? "no card"}; ${q.failures} flaky failure${q.failures === 1 ? "" : "s"} so far. A CI failure of only quarantined tests runs once more and never blocks a card.`,
      })),
    ];
    const at = this.d.now().toISOString();
    this.d.db.tx(() => {
      // Notes are synced only for quarantined tests: every other note is recorded once, when it happens.
      for (const kind of ["decision", "action", "failure", "parked", "note"] as const) {
        const now = new Map(current.filter((c) => c.kind === kind).map((c) => [c.ref, c]));
        const rows = this.d.db
          .all<{ ref: string; acknowledged_at: string | null; resolved: number }>(
            "SELECT ref, acknowledged_at, resolved FROM digest_items WHERE project = ? AND kind = ?",
            project,
            kind,
          )
          .filter((r) => kind !== "note" || r.ref.startsWith(QUARANTINE_REF));
        const known = new Map(rows.map((r) => [r.ref, r]));
        for (const [ref, c] of now) {
          const row = known.get(ref);
          if (!row)
            this.d.db.run(
              "INSERT INTO digest_items (project, kind, ref, card_id, title, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
              project,
              kind,
              ref,
              c.card,
              c.title,
              c.detail,
              at,
            );
          else if (row.resolved === 1)
            this.d.db.run(
              "UPDATE digest_items SET title = ?, detail = ?, created_at = ?, acknowledged_at = NULL, expired_at = NULL, resolved = 0 WHERE project = ? AND kind = ? AND ref = ?",
              c.title,
              c.detail,
              at,
              project,
              kind,
              ref,
            );
          else if (row.acknowledged_at === null)
            this.d.db.run(
              "UPDATE digest_items SET title = ?, detail = ? WHERE project = ? AND kind = ? AND ref = ?",
              c.title,
              c.detail,
              project,
              kind,
              ref,
            );
        }
        for (const r of rows)
          if (!now.has(r.ref) && r.resolved === 0 && !recorded(r.ref))
            this.d.db.run(
              "UPDATE digest_items SET resolved = 1, acknowledged_at = COALESCE(acknowledged_at, ?) WHERE project = ? AND kind = ? AND ref = ?",
              at,
              project,
              kind,
              r.ref,
            );
      }
      this.expire(project);
    });
    return sources;
  }

  /**
   * Acknowledge, as expired, the open routine items (merged, action, note) created more than
   * notifications.routineExpiryDays ago (HEART-80). Their sources are untouched: an expired action stays in the undo
   * log and can still be undone.
   */
  private expire(project: string): void {
    if (!this.d.routineExpiryDays) return;
    const now = this.d.now();
    const cutoff = new Date(now.getTime() - this.d.routineExpiryDays() * DAY_MS).toISOString();
    this.d.db.run(
      `UPDATE digest_items SET acknowledged_at = ?, expired_at = ?
       WHERE project = ? AND acknowledged_at IS NULL AND kind IN (${ROUTINE_KINDS.map(() => "?").join(", ")}) AND created_at < ?`,
      now.toISOString(),
      now.toISOString(),
      project,
      ...ROUTINE_KINDS,
      cutoff,
    );
  }

  /** The project's flow metrics over the last 7 days: what the digest shows and the metrics API returns. */
  flow(project: string): FlowMetrics {
    return flowMetrics(this.d.db, project, this.d.now());
  }

  /** The user acted on a card with a tap (an approval, a retry, an answer): the flow metrics count it. */
  recordTap(project: string, card: string, tap: UserTap): void {
    recordUserTap(this.d.db, project, card, tap, this.d.now());
  }

  /**
   * The project's digest as it stands: its open items in order, why Ready cards wait, quota, the daily rates and the
   * week's flow metrics.
   */
  async view(project: string): Promise<Digest & { flow: FlowMetrics }> {
    const sources = await this.sync(project);
    const decisions = new Map(sources.decisions.map((x) => [x.id, x]));
    const actions = new Map(sources.actions.map((x) => [x.id, x]));
    const items = this.openRows(project)
      .map((r) => this.itemOf(r, decisions, actions))
      .sort((a, b) => DIGEST_KINDS.indexOf(a.kind) - DIGEST_KINDS.indexOf(b.kind) || a.id - b.id);
    return {
      project,
      items,
      idle: sources.idle,
      quota: sources.quota,
      stats: this.stats(project),
      unopened: this.latest(project)?.opened_at === null,
      flow: this.flow(project),
      ...(sources.sweep ? { sweep: sources.sweep } : {}),
    };
  }

  /** One open item, or null. */
  item(id: number): (DigestItem & { open: boolean }) | null {
    const row = this.d.db.get<ItemRow & { acknowledged_at: string | null }>(
      "SELECT * FROM digest_items WHERE seq = ?",
      id,
    );
    if (!row) return null;
    return { ...this.itemOf(row, new Map(), new Map()), open: row.acknowledged_at === null };
  }

  /** The user opened the project's digest: its latest digest counts as opened. */
  open(project: string): void {
    const latest = this.latest(project);
    if (latest && latest.opened_at === null)
      this.d.db.run("UPDATE digests SET opened_at = ? WHERE seq = ?", this.d.now().toISOString(), latest.seq);
  }

  /** Acknowledge items, one by one; "all" takes every open item. Resolves with those it acknowledged. */
  acknowledge(project: string, items: number[] | "all"): number[] {
    const open = this.openRows(project).map((r) => r.seq);
    const chosen = items === "all" ? open : items;
    const unknown = chosen.filter((id) => !open.includes(id));
    if (unknown.length > 0)
      throw new Error(`not open items of ${project}'s digest: ${unknown.map((id) => `#${id}`).join(", ")}`);
    const at = this.d.now().toISOString();
    for (const id of chosen)
      this.d.db.run(
        "UPDATE digest_items SET acknowledged_at = ? WHERE seq = ? AND acknowledged_at IS NULL",
        at,
        id,
      );
    return chosen;
  }

  /** A decision accepted or swapped from the digest: it counts for the day's veto rate. */
  recordAudit(project: string, decision: string, verdict: "accepted" | "swapped"): void {
    const now = this.d.now();
    this.d.db.run(
      "INSERT INTO digest_audits (project, day, decision, verdict, at) VALUES (?, ?, ?, ?, ?)",
      project,
      localDay(now),
      decision,
      verdict,
      now.toISOString(),
    );
  }

  /** The last days' open rate (opened / sent digests) and veto rate (swapped / audited decisions), newest first. */
  stats(project: string): DigestDay[] {
    const sent = this.d.db.all<{ day: string; sent: number; opened: number }>(
      "SELECT day, COUNT(*) AS sent, COUNT(opened_at) AS opened FROM digests WHERE project = ? GROUP BY day",
      project,
    );
    const audits = this.d.db.all<{ day: string; audited: number; swapped: number }>(
      "SELECT day, COUNT(*) AS audited, SUM(verdict = 'swapped') AS swapped FROM digest_audits WHERE project = ? GROUP BY day",
      project,
    );
    const days = [...new Set([...sent.map((s) => s.day), ...audits.map((a) => a.day)])]
      .sort()
      .reverse()
      .slice(0, STAT_DAYS);
    return days.map((day) => {
      const s = sent.find((x) => x.day === day);
      const a = audits.find((x) => x.day === day);
      const sentN = s?.sent ?? 0;
      const openedN = s?.opened ?? 0;
      const audited = a?.audited ?? 0;
      const swapped = a?.swapped ?? 0;
      return {
        day,
        sent: sentN,
        opened: openedN,
        openRate: sentN > 0 ? openedN / sentN : null,
        audited,
        swapped,
        vetoRate: audited > 0 ? swapped / audited : null,
      };
    });
  }

  /**
   * Called on every tick: at the digest time (the configured hour, or when the sleep period ends), send each project
   * its digest, unless nothing new reached its inbox since its last one. Resolves with the projects sent to.
   */
  async maybeSend(): Promise<string[]> {
    if (!this.due()) return [];
    const sent: string[] = [];
    for (const project of this.d.projects()) {
      const digest = await this.view(project);
      const last = this.d.db.get<{ sent_at: string }>(
        "SELECT sent_at FROM digests WHERE project = ? ORDER BY seq DESC LIMIT 1",
        project,
      );
      const fresh = this.d.db.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM digest_items WHERE project = ? AND acknowledged_at IS NULL AND created_at > ?",
        project,
        last?.sent_at ?? "",
      );
      if ((fresh?.n ?? 0) === 0) continue;
      const now = this.d.now();
      this.d.db.run(
        "INSERT INTO digests (project, day, sent_at, items) VALUES (?, ?, ?, ?)",
        project,
        localDay(now),
        now.toISOString(),
        digest.items.length,
      );
      this.d.send(
        project,
        `${project}: your digest`,
        digestText(digest).slice(0, 300),
        `/p/${project}/digest`,
      );
      sent.push(project);
    }
    return sent;
  }

  /** Whether the digest time has come since the last tick (at most once a day). */
  private due(): boolean {
    const n = this.d.settings();
    const now = this.d.now();
    const period = periodAt(now, n.schedule, n.defaultPeriod);
    const lastPeriod = this.d.db.kvGet("digest.lastPeriod");
    this.d.db.kvSet("digest.lastPeriod", period);
    const today = localDay(now);
    if (this.d.db.kvGet("digest.lastDay") === today) return false;
    const due =
      n.digestAt === null
        ? lastPeriod === "sleep" && period !== "sleep"
        : now.getHours() * 60 + now.getMinutes() >= minutes(n.digestAt);
    if (due) this.d.db.kvSet("digest.lastDay", today);
    return due;
  }

  /** The last digest sent for the project. */
  private latest(project: string): { seq: number; opened_at: string | null } | undefined {
    return this.d.db.get<{ seq: number; opened_at: string | null }>(
      "SELECT seq, opened_at FROM digests WHERE project = ? ORDER BY seq DESC LIMIT 1",
      project,
    );
  }

  private openRows(project: string): ItemRow[] {
    return this.d.db.all<ItemRow>(
      "SELECT * FROM digest_items WHERE project = ? AND acknowledged_at IS NULL ORDER BY seq",
      project,
    );
  }

  private itemOf(r: ItemRow, decisions: Map<string, Decision>, actions: Map<string, UndoEntry>): DigestItem {
    const verbs: DigestVerb[] =
      r.kind === "decision"
        ? ["accept", "swap"]
        : r.kind === "action" && r.ref.startsWith(RELEASE_REF)
          ? ["undo"]
          : r.kind === "action" && !recorded(r.ref) && actions.get(r.ref)?.undoable !== false
            ? ["undo"]
            : [];
    const decision = decisions.get(r.ref);
    const choice = decision?.choice.trim().toLowerCase();
    return {
      id: r.seq,
      project: r.project,
      kind: r.kind,
      ref: r.ref,
      card: r.card_id,
      title: r.title,
      detail: r.detail,
      at: r.created_at,
      verbs,
      swapOptions: decision ? decision.options.filter((o) => o.trim().toLowerCase() !== choice) : [],
    };
  }
}

const HEADINGS: Record<DigestKind, string> = {
  decision: "Decisions to audit",
  action: "Actions to undo",
  failure: "Failures",
  parked: "Parked",
  note: "Notes",
  merged: "Merged",
};

const ratio = (n: number | null): string => (n === null ? "–" : String(Math.round(n * 10) / 10));

/**
 * The sweep section as text (HEART-126): the open items, each promotable or droppable, then the metrics. Nothing
 * when the ledger is empty and no item was ever swept.
 */
export function sweepText(sweep: DigestSweep): string[] {
  const m = sweep.metrics;
  if (sweep.open.length === 0 && m.findings === 0 && m.sweeps === 0 && m.ended === 0) return [];
  const lines = [`Sweep ledger (${sweep.open.length} open):`];
  for (const i of sweep.open) lines.push(`  sweep #${i.id} ${i.title} (${i.path}) [promote, drop]`);
  const share = m.obsoleteShare === null ? "–" : `${Math.round(m.obsoleteShare * 100)}%`;
  lines.push(
    `  ${ratio(m.findingsPerMergedCard)} findings per merged card this week (${m.findings}/${m.merged}), ${ratio(m.itemsPerSweep)} items per sweep, ${share} obsolete`,
  );
  return lines;
}

/**
 * A digest as text, in its order: decisions to audit, actions to undo, failures and parked cards, notes, why Ready cards did
 * not run, merged cards in one line, quota, then the week's flow metrics (last, so a notification cut short keeps
 * what waits for the user).
 */
export function digestText(digest: Digest & { flow?: FlowMetrics }): string {
  const lines: string[] = [];
  for (const kind of ["decision", "action", "failure", "parked", "note"] as const) {
    const items = digest.items.filter((i) => i.kind === kind);
    if (items.length === 0) continue;
    lines.push(`${HEADINGS[kind]}:`);
    for (const i of items) {
      const verbs = i.verbs.length > 0 ? ` [${i.verbs.join(", ")}]` : "";
      lines.push(`  #${i.id} ${i.title}${verbs}`, ...(i.detail ? [`     ${i.detail}`] : []));
    }
  }
  if (digest.idle.length > 0) lines.push("Did not run:", ...digest.idle.map((l) => `  ${l}`));
  const merged = digest.items.filter((i) => i.kind === "merged");
  if (merged.length > 0) lines.push(`Merged (${merged.length}): ${merged.map((i) => i.ref).join(", ")}`);
  if (digest.sweep) lines.push(...sweepText(digest.sweep));
  if (digest.quota.length > 0) lines.push(`Quota: ${digest.quota.join("; ")}`);
  if (lines.length === 0) lines.push("Nothing waits for you.");
  const flow = digest.flow ? flowText(digest.flow) : [];
  if (flow.length > 0) lines.push("Last 7 days:", ...flow.map((l) => `  ${l}`));
  return lines.join("\n");
}
