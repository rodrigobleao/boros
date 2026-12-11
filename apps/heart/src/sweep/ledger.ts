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
  status: string;
  createdAt: string;
}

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

  /** How many items of a project are open. */
  openCount(project: string): number {
    return (
      this.db.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM sweep_items WHERE project = ? AND status = 'open'",
        project,
      )?.n ?? 0
    );
  }
}
