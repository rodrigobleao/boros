import { z } from "zod";
import type { Db } from "../db/database";

/** How a stop ended, once known: the card finished, was cancelled, or stopped again. */
export const STOP_ENDINGS = ["done", "cancelled", "blocked"] as const;
export type StopEnding = (typeof STOP_ENDINGS)[number];

/** What followed a stop when it was recorded: a retry due at a time, the digest with why, or unknown (backfilled). */
export type StopPlan = { kind: "retry"; dueAt: string } | { kind: "digest"; why: string };

/** One stop of a card, as kept in card_stops (HEART-163). */
export interface CardStop {
  id: number;
  project: string;
  card: string;
  cause: string;
  /** The full reason, never truncated. */
  reason: string;
  /** The n-th stop of this card for this cause (0 for a backfilled stop, whose cause is unknown). */
  attempt: number;
  heartVersion: string | null;
  stoppedAt: string;
  plan: "retry" | "digest" | "unknown";
  dueAt: string | null;
  planNote: string | null;
  resumedAt: string | null;
  ended: StopEnding | null;
  endedAt: string | null;
  backfilled: boolean;
}

interface Row {
  id: number;
  project: string;
  card_id: string;
  cause: string;
  reason: string;
  attempt: number;
  heart_version: string | null;
  stopped_at: string;
  plan: string;
  due_at: string | null;
  plan_note: string | null;
  resumed_at: string | null;
  ended: string | null;
  ended_at: string | null;
  backfilled: number;
}

const Ending = z.enum(STOP_ENDINGS);
const Files = z.array(z.string());

/** What a merged card needed on its way: the files it conflicted on, its runs and the rebases that moved it. */
export interface MergeHistory {
  conflictFiles: string[];
  runs: number;
  rebases: number;
}

/** The version of the heart that is running: the newest `heart.started` in the event log (null before any). */
const HEART_VERSION = `(SELECT json_extract(data, '$.version') FROM events
  WHERE card IS NULL AND kind = 'heart.started' ORDER BY seq DESC LIMIT 1)`;

/**
 * The history of a card's stops (HEART-163): one row per stop, appended, whose outcome is filled once known.
 * card_recovery keeps only the last stop and what follows it; this keeps them all, for audit and analysis.
 */
export class CardStops {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Append a stop. The card's earlier stop still open ends as `blocked`: it stopped again. */
  record(project: string, card: string, cause: string, reason: string, plan: StopPlan): void {
    const at = this.now().toISOString();
    this.end(project, card, "blocked", at);
    this.db.run(
      `INSERT INTO card_stops (project, card_id, cause, reason, attempt, heart_version, stopped_at, plan, due_at, plan_note)
       VALUES (?, ?, ?, ?,
         (SELECT COUNT(*) + 1 FROM card_stops WHERE project = ? AND card_id = ? AND cause = ? AND backfilled = 0),
         ${HEART_VERSION}, ?, ?, ?, ?)`,
      project,
      card,
      cause,
      reason,
      project,
      card,
      cause,
      at,
      plan.kind,
      plan.kind === "retry" ? plan.dueAt : null,
      plan.kind === "digest" ? plan.why : null,
    );
  }

  /** The card runs again after its last stop: its first resume is kept. */
  resumed(project: string, card: string): void {
    this.db.run(
      `UPDATE card_stops SET resumed_at = COALESCE(resumed_at, ?)
       WHERE project = ? AND card_id = ? AND ended IS NULL AND backfilled = 0`,
      this.now().toISOString(),
      project,
      card,
    );
  }

  /**
   * The card's recovery was dropped: a done or cancelled card ends its open stop as such (read from the cached
   * card); any other status means it was retried by hand, which resumes it. One statement.
   */
  dropped(project: string, card: string): void {
    const at = this.now().toISOString();
    this.db.run(
      `UPDATE card_stops SET
         resumed_at = CASE WHEN c.status IN ('done', 'cancelled') THEN resumed_at ELSE COALESCE(resumed_at, ?) END,
         ended = CASE WHEN c.status IN ('done', 'cancelled') THEN c.status ELSE NULL END,
         ended_at = CASE WHEN c.status IN ('done', 'cancelled') THEN ? ELSE NULL END
       FROM (SELECT status FROM cards WHERE project = ? AND id = ?) AS c
       WHERE card_stops.project = ? AND card_stops.card_id = ? AND card_stops.ended IS NULL AND card_stops.backfilled = 0`,
      at,
      at,
      project,
      card,
      project,
      card,
    );
  }

  /** Close the card's open stop with how it ended. */
  end(project: string, card: string, ending: StopEnding, at = this.now().toISOString()): void {
    this.db.run(
      `UPDATE card_stops SET ended = ?, ended_at = ?
       WHERE project = ? AND card_id = ? AND ended IS NULL AND backfilled = 0`,
      ending,
      at,
      project,
      card,
    );
  }

  /** A rebase moved the card's branch; `conflicts` are the files it stopped on (empty when it applied cleanly). */
  rebased(project: string, card: string, conflicts: readonly string[]): void {
    this.db.run(
      "INSERT INTO card_rebases (project, card_id, at, conflicts) VALUES (?, ?, ?, ?)",
      project,
      card,
      this.now().toISOString(),
      JSON.stringify([...conflicts]),
    );
  }

  /** The card's stops, oldest first. */
  list(project: string, card: string): CardStop[] {
    return this.db
      .all<Row>("SELECT * FROM card_stops WHERE project = ? AND card_id = ? ORDER BY id", project, card)
      .map(toStop);
  }
}

/** What a card needed before it merged: its runs (card_attempts) and the rebases that moved it, with their conflicts. */
export function mergeHistory(db: Db, project: string, card: string): MergeHistory {
  const runs =
    db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM card_attempts WHERE project = ? AND card_id = ?",
      project,
      card,
    )?.n ?? 0;
  const rebases = db.all<{ conflicts: string }>(
    "SELECT conflicts FROM card_rebases WHERE project = ? AND card_id = ? ORDER BY id",
    project,
    card,
  );
  const files = new Set<string>();
  for (const r of rebases) for (const f of parseFiles(r.conflicts)) files.add(f);
  return { conflictFiles: [...files], runs, rebases: rebases.length };
}

function parseFiles(json: string): string[] {
  try {
    const parsed = Files.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : [];
  } catch {
    // A row written by hand or damaged: it names no files.
    return [];
  }
}

function toStop(row: Row): CardStop {
  const ended = Ending.safeParse(row.ended);
  const plan = row.plan === "retry" || row.plan === "digest" ? row.plan : "unknown";
  return {
    id: row.id,
    project: row.project,
    card: row.card_id,
    cause: row.cause,
    reason: row.reason,
    attempt: row.attempt,
    heartVersion: row.heart_version,
    stoppedAt: row.stopped_at,
    plan,
    dueAt: row.due_at,
    planNote: row.plan_note,
    resumedAt: row.resumed_at,
    ended: ended.success ? ended.data : null,
    endedAt: row.ended_at,
    backfilled: row.backfilled !== 0,
  };
}
