import type { Db } from "../db/database";
import type { Finding } from "../sessions/protocol";
import type { Triage } from "./triage";

/** One small finding recorded in a project's sweep ledger instead of a card. */
export interface SweepItem {
  id: number;
  project: string;
  /** The card whose fang found it. */
  card: string;
  title: string;
  path: string;
  detail: string;
  kind: string;
  decidedBy: "rule" | "judge";
  /** Why it was swept: the rule's or the judge's reason. */
  reason: string;
  status: SweepStatus | string;
  createdAt: string;
  /** The last sweep card that took it (HEART-125); null before any. */
  sweepCard: string | null;
  /** How many sweeps it failed. */
  failures: number;
  /** Why it ended as it did (obsolete, promoted, failed, judged); null while it never ended a sweep. */
  outcomeReason: string | null;
  /** The commit of its sweep card that fixed it. */
  commit: string | null;
}

/**
 * An item's place in its life (HEART-125): `open` waits for a sweep; `sweeping` is taken by a sweep card; `fixed` has
 * its commit on that card's branch; `done` merged; `obsolete` and `promoted` (to a card of its own) ended with a
 * reason; `judging` failed too many sweeps and waits for the judge.
 */
export type SweepStatus = "open" | "sweeping" | "fixed" | "done" | "obsolete" | "promoted" | "judging";

/** Statuses of an item a sweep card holds. */
export const IN_FLIGHT: readonly SweepStatus[] = ["sweeping", "fixed"];

/** The kv key linking an undo log entry to the sweep item it promoted or dropped. */
const undoKey = (entry: string): string => `sweep-undo:${entry}`;

interface Row {
  id: number;
  project: string;
  card_id: string;
  title: string;
  path: string;
  detail: string;
  kind: string;
  decided_by: string;
  reason: string;
  status: string;
  created_at: string;
  sweep_card: string | null;
  failures: number;
  outcome_reason: string | null;
  commit_sha: string | null;
}

function item(r: Row): SweepItem {
  return {
    id: r.id,
    project: r.project,
    card: r.card_id,
    title: r.title,
    path: r.path,
    detail: r.detail,
    kind: r.kind,
    decidedBy: r.decided_by === "judge" ? "judge" : "rule",
    reason: r.reason,
    status: r.status,
    createdAt: r.created_at,
    sweepCard: r.sweep_card,
    failures: r.failures,
    outcomeReason: r.outcome_reason,
    commit: r.commit_sha,
  };
}

/** The sweep ledger (HEART-108), in the heart's database: small findings waiting to be fixed together. */
export class SweepLedger {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Record a swept finding of `card`'s with its triage. */
  add(project: string, card: string, finding: Finding, triage: Triage): SweepItem {
    const createdAt = this.now().toISOString();
    this.db.run(
      `INSERT INTO sweep_items (project, card_id, title, path, detail, kind, decided_by, reason, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      project,
      card,
      finding.title,
      finding.path,
      finding.detail,
      triage.kind,
      triage.decidedBy,
      triage.reason,
      createdAt,
    );
    const row = this.db.get<Row>("SELECT * FROM sweep_items WHERE id = last_insert_rowid()");
    if (!row) throw new Error(`the sweep item of ${card} (${finding.path}) was not stored`);
    return item(row);
  }

  /** A project's open items, oldest first. */
  open(project: string): SweepItem[] {
    return this.db
      .all<Row>("SELECT * FROM sweep_items WHERE project = ? AND status = 'open' ORDER BY id", project)
      .map(item);
  }

  /** A project's items still being tracked: waiting for a sweep, taken by one or waiting for the judge. */
  unfinished(project: string): SweepItem[] {
    return this.db
      .all<Row>(
        "SELECT * FROM sweep_items WHERE project = ? AND status IN ('open', 'sweeping', 'fixed', 'judging') ORDER BY id",
        project,
      )
      .map(item);
  }

  /** The same problem was found again (HEART-109): `note` joins the item's detail, once. */
  alsoFound(project: string, id: number, note: string): void {
    const detail = this.get(project, id)?.detail;
    if (detail === undefined) throw new Error(`${project} has no sweep item #${id}`);
    if (detail.includes(note)) return;
    this.db.run(
      "UPDATE sweep_items SET detail = ? WHERE project = ? AND id = ?",
      `${detail}\n\n${note}`,
      project,
      id,
    );
  }

  /** How many items of a project are open. */
  openCount(project: string): number {
    return (
      this.db.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM sweep_items WHERE project = ? AND status = 'open'",
        project,
      )?.n ?? 0
    );
  }

  /** One item of a project's, whatever its status. */
  get(project: string, id: number): SweepItem | null {
    const row = this.db.get<Row>("SELECT * FROM sweep_items WHERE project = ? AND id = ?", project, id);
    return row ? item(row) : null;
  }

  /** The items a sweep card took, whatever became of them, by id. */
  ofCard(project: string, card: string): SweepItem[] {
    return this.db
      .all<Row>("SELECT * FROM sweep_items WHERE project = ? AND sweep_card = ? ORDER BY id", project, card)
      .map(item);
  }

  /** A project's items in one status, oldest first. */
  withStatus(project: string, status: SweepStatus): SweepItem[] {
    return this.db
      .all<Row>("SELECT * FROM sweep_items WHERE project = ? AND status = ? ORDER BY id", project, status)
      .map(item);
  }

  /** A sweep card takes these open items. */
  take(project: string, ids: number[], card: string): void {
    this.db.tx(() => {
      for (const id of ids)
        this.db.run(
          "UPDATE sweep_items SET status = 'sweeping', sweep_card = ? WHERE project = ? AND id = ? AND status = 'open'",
          card,
          project,
          id,
        );
    });
  }

  /** Its sweep card's branch fixed the item in `commit`; done once the card merges. */
  fixed(project: string, id: number, commit: string): void {
    this.db.run(
      "UPDATE sweep_items SET status = 'fixed', commit_sha = ? WHERE project = ? AND id = ?",
      commit,
      project,
      id,
    );
  }

  /** The item ended for good: merged (`done`), no longer true (`obsolete`) or a card of its own (`promoted`). */
  close(project: string, id: number, status: "done" | "obsolete" | "promoted", reason: string): void {
    this.db.run(
      "UPDATE sweep_items SET status = ?, outcome_reason = ? WHERE project = ? AND id = ?",
      status,
      reason,
      project,
      id,
    );
  }

  /**
   * A sweep failed the item: it goes back to the ledger, or to the judge once it failed `judgeAfter` sweeps. Resolves
   * with its new status.
   */
  fail(project: string, id: number, reason: string, judgeAfter: number): SweepStatus {
    const failures = (this.get(project, id)?.failures ?? 0) + 1;
    const status: SweepStatus = failures >= judgeAfter ? "judging" : "open";
    this.db.run(
      "UPDATE sweep_items SET status = ?, failures = ?, outcome_reason = ?, commit_sha = NULL WHERE project = ? AND id = ?",
      status,
      failures,
      reason,
      project,
      id,
    );
    return status;
  }

  /** An undo log entry (HEART-126) promoted or dropped this item: its undo sends the item back to the ledger. */
  linkUndo(entry: string, project: string, id: number): void {
    this.db.kvSet(undoKey(entry), JSON.stringify({ project, id }));
  }

  /** The item an undo log entry promoted or dropped, or null when the entry is about no sweep item. */
  ofUndo(entry: string): SweepItem | null {
    const raw = this.db.kvGet(undoKey(entry));
    if (raw === null) return null;
    const link: unknown = JSON.parse(raw);
    if (
      typeof link !== "object" ||
      link === null ||
      !("project" in link) ||
      !("id" in link) ||
      typeof link.project !== "string" ||
      typeof link.id !== "number"
    )
      throw new Error(`the sweep item of ${entry} is recorded unreadably: ${raw}`);
    return this.get(link.project, link.id);
  }

  /** The judge sent the item back to the ledger for another sweep. */
  reopen(project: string, id: number, reason: string): void {
    this.db.run(
      "UPDATE sweep_items SET status = 'open', outcome_reason = ? WHERE project = ? AND id = ?",
      reason,
      project,
      id,
    );
  }
}
