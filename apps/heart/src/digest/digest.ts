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
  displayCardRef,
  displayCardRefs,
  type FlowMetrics,
  type Settings,
  type SloReportView,
  type SloResultView,
  type UndoEntry,
} from "@boros/shared";
import type { Db } from "../db/database";
import { type CriticalPathEntry, criticalPathText } from "../loops/critical-path";
import { flowMetrics, flowText, recordUserTap, type UserTap } from "../metrics/flow";
import { periodAt } from "../notifications/route";
import { type LateFindings, lateFindings } from "../pipeline/review";
import { type BudgetYield, budgetYieldText } from "../scheduler/budget-policy";
import { type IdleMinutes, idleMinutesText } from "../scheduler/waits";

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
  /** The project has one repository: card ids read `#12` instead of `repo#12` (boros#848); absent: false. */
  singleRepo?: boolean;
  /** boros's SLOs over their window (boros#1200): only the boros project's digest has them; absent: no SLO section. */
  slo?: SloReportView;
  /**
   * Nightly grooming (boros#1190, ADR 0104): the undo log entries its runs made, and the ranked critical path of the
   * project's Ready cards; absent: no Grooming section.
   */
  grooming?: { actions: string[]; criticalPath: CriticalPathEntry[] };
}

/**
 * The Grooming section of a digest (boros#1190, ADR 0104): the open items grooming left (its actions, each with its
 * undo, and its notes: refused actions, a night it did not run and why), with the critical path of the Ready cards.
 */
export interface GroomingView {
  /** The ids of the digest's open items that are grooming's, in the digest's order. */
  items: number[];
  criticalPath: CriticalPathEntry[];
}

/** Refs of the notes grooming records (loops/grooming.ts, loops/grooming-guard.ts): refused, skipped or failed. */
export const GROOMING_NOTE_REF = "grooming-";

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
  expired_at: string | null;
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
/** Refs of a burn of the error budget's feature counts (boros#1399): one note per burn, by when it was first seen. */
export const BUDGET_YIELD_REF = "budget-yield:";
/** The ref of a project's note of idle minutes by hold cause for one day (boros#1424): `idle-minutes:<day>`. */
export const IDLE_MINUTES_REF = "idle-minutes:";
/** Refs of non-critical incidents (boros#1237): notes, recorded when the incident changes. */
export const INCIDENT_REF = "incident:";
const recorded = (ref: string) => ref.startsWith(EXTENSION_REF) || ref.startsWith(RELEASE_REF);
/** The detail of a merged item: the risk its card merged at, without waiting for the user (boros#1594). */
export function mergedDetail(risk: Card["risk"]): string {
  return `risk ${risk}: merged without waiting for the user`;
}
/** Kinds of routine items: they expire after notifications.routineExpiryDays (HEART-80); the others never do. */
export const ROUTINE_KINDS = ["merged", "action", "note"] as const satisfies readonly DigestKind[];
const DAY_MS = 24 * 60 * 60 * 1000;
/** Days of rates a digest shows. */
const STAT_DAYS = 7;
/** Days between two weekly summaries of old provisional decisions, and the age that makes a decision old (HEART-147). */
const WEEK_DAYS = 7;
/** kv key of a project's last weekly summary: when it was sent and the digest (seq) that carried it. */
const weeklyKey = (project: string) => `digest.weekly:${project}`;

/**
 * A digest as the user reads it: its items with the week's flow metrics, the week's review findings opened after a
 * first review (boros#1522) and, for boros itself, its SLOs.
 */
export type DigestView = Digest & {
  flow: FlowMetrics;
  lateFindings: LateFindings;
  slo?: SloReportView;
  grooming?: GroomingView;
};

/** The weekly summary of old provisional decisions a digest carries (HEART-147). */
export type OldProvisional = NonNullable<Digest["oldProvisional"]>;

/**
 * A provisional decision the digest pins on top until it is accepted or swapped (HEART-147): one that is hard to
 * walk back, behind a one-way door or with a high reversal cost.
 */
export function pinnedDecision(d: Pick<Decision, "door" | "reversalCost">): boolean {
  return d.door === "one-way" || d.reversalCost === "high";
}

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

  /**
   * A merged card goes in the next digest, collapsed with the others into one line. Only an irreversible step waits
   * for the user (boros#156, boros#1594): every other card merges without waiting, whatever its risk, so its item
   * keeps the risk it merged at for the user to audit.
   */
  recordMerged(project: string, card: Pick<Card, "id" | "title"> & { risk?: Card["risk"] }): void {
    this.d.db.run(
      `INSERT INTO digest_items (project, kind, ref, card_id, title, detail, created_at) VALUES (?, 'merged', ?, ?, ?, ?, ?)
       ON CONFLICT(project, kind, ref) DO NOTHING`,
      project,
      card.id,
      card.id,
      card.title,
      card.risk ? mergedDetail(card.risk) : "",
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
   * A non-critical incident's notification (boros#1237): one note per incident, with its summary and count, updated by
   * each of its later changes. A change brings it back to the inbox if the user acknowledged it.
   */
  recordIncident(
    project: string,
    incident: { id: number; card: string | null; title: string; detail: string },
  ): void {
    this.d.db.run(
      `INSERT INTO digest_items (project, kind, ref, card_id, title, detail, created_at) VALUES (?, 'note', ?, ?, ?, ?, ?)
       ON CONFLICT(project, kind, ref) DO UPDATE SET title = excluded.title, detail = excluded.detail, created_at = excluded.created_at, acknowledged_at = NULL, expired_at = NULL, resolved = 0`,
      project,
      `${INCIDENT_REF}${incident.id}`,
      incident.card,
      incident.title,
      incident.detail,
      this.d.now().toISOString(),
    );
  }

  /**
   * What features did under a burned error budget (boros#1399): one note per burn, with how many features yielded to
   * fixes and how many ran under slo.burnFeatureSlots, updated as the counts grow. A change brings it back to the inbox
   * if the user acknowledged it.
   */
  recordBudgetYield(project: string, y: BudgetYield, limit: number): void {
    this.d.db.run(
      `INSERT INTO digest_items (project, kind, ref, card_id, title, detail, created_at) VALUES (?, 'note', ?, NULL, ?, ?, ?)
       ON CONFLICT(project, kind, ref) DO UPDATE SET detail = excluded.detail, acknowledged_at = NULL, expired_at = NULL, resolved = 0`,
      project,
      `${BUDGET_YIELD_REF}${y.since}`,
      "Features yield to fixes while the error budget burns",
      budgetYieldText(y, limit),
      this.d.now().toISOString(),
    );
  }

  /**
   * A project's idle minutes by hold cause for one day (boros#1424): one note per day, updated as minutes accrue. A
   * day with no whole minute yet records nothing.
   */
  recordIdleMinutes(project: string, m: IdleMinutes): void {
    const detail = idleMinutesText(m);
    if (!detail) return;
    this.d.db.run(
      `INSERT INTO digest_items (project, kind, ref, card_id, title, detail, created_at) VALUES (?, 'note', ?, NULL, ?, ?, ?)
       ON CONFLICT(project, kind, ref) DO UPDATE SET detail = excluded.detail`,
      project,
      `${IDLE_MINUTES_REF}${m.day}`,
      "Idle minutes by hold cause",
      detail,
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

  /** The project's review findings of the last 7 days opened after a pull request's first review (boros#1522). */
  lateFindings(project: string): LateFindings {
    const now = this.d.now();
    return lateFindings(this.d.db, new Date(now.getTime() - STAT_DAYS * DAY_MS), now, project);
  }

  /** The user acted on a card with a tap (an approval, a retry, an answer): the flow metrics count it. */
  recordTap(project: string, card: string, tap: UserTap): void {
    recordUserTap(this.d.db, project, card, tap, this.d.now());
  }

  /**
   * The project's digest as it stands: its open items in order, why Ready cards wait, quota, the daily rates and the
   * week's flow metrics.
   */
  async view(project: string): Promise<DigestView> {
    return (await this.compose(project)).digest;
  }

  /** The digest as it stands, with the decisions it was built from. */
  private async compose(project: string): Promise<{ digest: DigestView; decisions: Map<string, Decision> }> {
    const sources = await this.sync(project);
    const decisions = new Map(sources.decisions.map((x) => [x.id, x]));
    const actions = new Map(sources.actions.map((x) => [x.id, x]));
    // Items keep canonical ids in storage; what the user reads shows `#12` in a single-repo project (boros#848).
    const single = sources.singleRepo === true;
    const show = (text: string) => displayCardRefs(text, single);
    const items = this.openRows(project)
      .map((r) => this.itemOf(r, decisions, actions))
      .map((i) => ({ ...i, title: show(i.title), detail: show(i.detail) }))
      .sort(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) ||
          DIGEST_KINDS.indexOf(a.kind) - DIGEST_KINDS.indexOf(b.kind) ||
          a.id - b.id,
      );
    const weekly = this.lastWeekly(project);
    const latest = this.latest(project);
    const grooming = groomingView(items, sources.grooming, show);
    const digest = {
      project,
      items,
      // The latest digest sent carried the weekly summary: it still shows, with what is still old and open.
      oldProvisional:
        weekly && latest && weekly.seq === latest.seq ? this.oldProvisional(items, decisions) : null,
      idle: sources.idle.map(show),
      quota: sources.quota,
      stats: this.stats(project),
      unopened: this.latest(project)?.opened_at === null,
      flow: this.flow(project),
      lateFindings: this.lateFindings(project),
      ...(sources.sweep ? { sweep: sources.sweep } : {}),
      ...(sources.slo ? { slo: sources.slo } : {}),
      ...(grooming ? { grooming } : {}),
      ...(single ? { singleRepo: true } : {}),
    };
    return { digest, decisions };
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

  /**
   * The open decision items of the project among `items` (HEART-147), and the ids that are not one: what a batch
   * accept may take.
   */
  openDecisions(
    project: string,
    items: number[],
  ): { found: Array<{ id: number; ref: string }>; unknown: number[] } {
    const open = new Map(
      this.openRows(project)
        .filter((r) => r.kind === "decision")
        .map((r) => [r.seq, r.ref]),
    );
    const ids = [...new Set(items)];
    const found: Array<{ id: number; ref: string }> = [];
    const unknown: number[] = [];
    for (const id of ids) {
      const ref = open.get(id);
      if (ref === undefined) unknown.push(id);
      else found.push({ id, ref });
    }
    return { found, unknown };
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
      const { digest, decisions } = await this.compose(project);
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
      // The weekly summary (HEART-147): the first digest sent a week or more after the previous one, if any is old.
      const previous = this.lastWeekly(project);
      const weeklyDue = !previous || now.getTime() - Date.parse(previous.at) >= WEEK_DAYS * DAY_MS;
      const summary = weeklyDue ? this.oldProvisional(digest.items, decisions) : null;
      const seq = this.latest(project)?.seq;
      if (summary && seq !== undefined)
        this.d.db.kvSet(weeklyKey(project), JSON.stringify({ at: now.toISOString(), seq }));
      this.d.send(
        project,
        `${project}: your digest`,
        digestText({ ...digest, oldProvisional: summary }).slice(0, 300),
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

  /** The project's last weekly summary of old provisional decisions: when it was sent, and in which digest. */
  private lastWeekly(project: string): { at: string; seq: number } | null {
    const raw = this.d.db.kvGet(weeklyKey(project));
    if (!raw) return null;
    try {
      const v = JSON.parse(raw) as { at?: unknown; seq?: unknown };
      if (typeof v.at === "string" && typeof v.seq === "number") return { at: v.at, seq: v.seq };
    } catch (e) {
      console.warn(`the weekly digest summary of ${project} could not be read; starting over`, e);
    }
    return null;
  }

  /** The open decision items whose provisional decision is older than a week, or null when there is none. */
  private oldProvisional(items: DigestItem[], decisions: Map<string, Decision>): OldProvisional | null {
    const cutoff = this.d.now().getTime() - WEEK_DAYS * DAY_MS;
    const old = items.filter((i) => {
      const d = i.kind === "decision" ? decisions.get(i.ref) : undefined;
      return d !== undefined && Date.parse(d.createdAt) < cutoff;
    });
    return old.length > 0 ? { count: old.length, items: old.map((i) => i.id) } : null;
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
    const decision = r.kind === "decision" ? decisions.get(r.ref) : undefined;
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
      pinned: decision !== undefined && pinnedDecision(decision),
      expired: r.expired_at !== null,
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

/**
 * The Grooming section of a digest from its open items: grooming's actions (by undo log entry) and notes. Null when
 * grooming left nothing open: the critical path shows beside what grooming did, not in every digest.
 */
export function groomingView(
  items: DigestItem[],
  grooming: DigestSources["grooming"],
  show: (text: string) => string = (t) => t,
): GroomingView | null {
  if (!grooming) return null;
  const actions = new Set(grooming.actions);
  const ids = items
    .filter(
      (i) =>
        (i.kind === "action" && actions.has(i.ref)) ||
        (i.kind === "note" && i.ref.startsWith(GROOMING_NOTE_REF)),
    )
    .map((i) => i.id);
  if (ids.length === 0) return null;
  return {
    items: ids,
    criticalPath: grooming.criticalPath.map((e) => ({
      ...e,
      card: show(e.card),
      title: show(e.title),
      waitsFor: e.waitsFor.map(show),
    })),
  };
}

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

const percent = (share: number): string => `${Math.round(share * 1000) / 10}%`;

/**
 * The week's review findings opened after a first review, as text (boros#1522): their share of all findings opened,
 * split into code no fix touched since an earlier review (the first review missed it) and code a fix changed. Nothing
 * when no finding was opened.
 */
export function lateFindingsText(late: LateFindings): string[] {
  if (late.opened === 0 || late.lateShare === null) return [];
  const share = (n: number | null) => (n === null ? "–" : percent(n));
  return [
    `Review findings opened after the first review: ${share(late.lateShare)} (${late.late}/${late.opened}); in unchanged code ${share(late.unchangedShare)} (${late.unchanged}), in code a fix changed ${share(late.fixedShare)} (${late.fixed})`,
  ];
}

/**
 * boros's SLOs as text (boros#1200): one line each over its window, with its target, the bad outcomes and the error
 * budget left; a burned SLO says so, and which window holds the policy (boros#1199): an SLO burned over its long
 * window holds it only while it is still burning over its short one, since its first bad outcome there, and features
 * then yield to fixes (boros#1399); one under target there is recovering, and features start (boros#1375).
 */
export function sloText(report: SloReportView): string[] {
  const first = report.slos[0];
  if (!first) return [];
  const days = Math.round((Date.parse(first.window.to) - Date.parse(first.window.from)) / DAY_MS);
  const holding = report.slos.some((s) => s.burned && (s.short?.burning ?? true));
  const state = !report.burned
    ? ""
    : holding
      ? ": error budget burned, features yield to fixes"
      : ": error budget burned, recovering, features start";
  const lines = [`SLOs (${days}-day window)${state}:`];
  for (const s of report.slos)
    lines.push(
      `  ${s.id} ${percent(s.value)} (target ${percent(s.target)}), ${s.bad}/${s.total} bad, ${percent(s.budgetLeft)} budget left${s.burned ? ` — BURNED${burnText(s)}` : ""}`,
    );
  return lines;
}

/** What a burned SLO's short window says (boros#1375): it holds the policy since when, or it is recovering. */
function burnText(s: SloResultView): string {
  const short = s.short;
  if (!short) return "";
  if (!short.burning)
    return `, recovering: under target over the last ${short.hours} h (${short.bad}/${short.total} bad)`;
  return `, burning over the last ${short.hours} h${short.since ? ` since ${short.since}` : ""}: features yield to fixes`;
}

/**
 * A digest as text, in its order: decisions to audit, actions to undo, what nightly grooming did with the critical path
 * of the Ready cards, failures and parked cards, notes, why Ready cards did not run, merged cards in one line (high-risk ones marked), quota, boros's SLOs, the week's review findings opened late, then the week's flow metrics (last, so a notification cut short keeps
 * what waits for the user).
 */
export function digestText(
  digest: Digest & {
    flow?: FlowMetrics;
    slo?: SloReportView;
    lateFindings?: LateFindings;
    grooming?: GroomingView;
  },
): string {
  const lines: string[] = [];
  const groomed = new Set(digest.grooming?.items ?? []);
  const section = (heading: string, items: Digest["items"]) => {
    if (items.length === 0) return;
    lines.push(`${heading}:`);
    for (const i of items) {
      const verbs = i.verbs.length > 0 ? ` [${i.verbs.join(", ")}]` : "";
      lines.push(`  #${i.id} ${i.title}${verbs}`, ...(i.detail ? [`     ${i.detail}`] : []));
    }
  };
  // Decisions hard to walk back come first, until accepted or swapped (HEART-147).
  section(
    "Pinned decisions",
    digest.items.filter((i) => i.pinned === true),
  );
  const old = digest.oldProvisional;
  if (old) lines.push(`${old.count} provisional decisions older than a week`);
  for (const kind of ["decision", "action", "failure", "parked", "note"] as const) {
    section(
      HEADINGS[kind],
      digest.items.filter((i) => i.kind === kind && i.pinned !== true && !groomed.has(i.id)),
    );
    // Nightly grooming (ADR 0104): each of its actions with its undo, its notes, then the critical path.
    if (kind === "action" && digest.grooming) {
      section(
        "Grooming",
        digest.items.filter((i) => groomed.has(i.id)),
      );
      lines.push(...criticalPathText(digest.grooming.criticalPath).map((l) => `  ${l}`));
    }
  }
  if (digest.idle.length > 0) lines.push("Did not run:", ...digest.idle.map((l) => `  ${l}`));
  const merged = digest.items.filter((i) => i.kind === "merged");
  if (merged.length > 0)
    lines.push(
      `Merged (${merged.length}): ${merged
        .map((i) => {
          const ref = displayCardRef(i.ref, digest.singleRepo === true);
          // A high-risk card merged without waiting (boros#1594): the line says so, for the user to audit it.
          return i.detail === mergedDetail("high") ? `${ref} (high risk)` : ref;
        })
        .join(", ")}`,
    );
  if (digest.sweep) lines.push(...sweepText(digest.sweep));
  if (digest.quota.length > 0) lines.push(`Quota: ${digest.quota.join("; ")}`);
  if (lines.length === 0) lines.push("Nothing waits for you.");
  if (digest.slo) lines.push(...sloText(digest.slo));
  if (digest.lateFindings) lines.push(...lateFindingsText(digest.lateFindings));
  const flow = digest.flow ? flowText(digest.flow) : [];
  if (flow.length > 0) lines.push("Last 7 days:", ...flow.map((l) => `  ${l}`));
  return lines.join("\n");
}
