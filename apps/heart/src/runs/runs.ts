import { type DigestItem, type RunKind, RunSummary, type UnseenRun } from "@boros/shared";
import { z } from "zod";
import type { Db } from "../db/database";
import { buildRunSummary, type RunCardRef, type RunFacts, type RunRecord, withDigestItems } from "./summary";

export interface RunLogDeps {
  db: Db;
  /** What the heart knows about the project for a run's window, read when the run ends. */
  facts: (project: string, window: { since: string; until: string }) => Promise<RunFacts>;
  /** The project's open digest items (synced with their sources). */
  items: (project: string) => Promise<DigestItem[]>;
  now: () => Date;
}

interface Row {
  id: number;
  project: string;
  kind: RunKind;
  started_at: string;
  ended_at: string | null;
  cards: string;
  failures: string;
  summary: string | null;
  seen_at: string | null;
}

const Cards = z.array(z.object({ card: z.string(), title: z.string() }));
const Failures = z.array(z.object({ card: z.string(), why: z.string() }));

/**
 * Each eat and lick all of a project (UI-35): recorded when it starts, its summary frozen when it ends, and shown to
 * the user once. A run of a kind that is already open continues (an eat resumed after a pause is the same eat).
 */
export class RunLog {
  constructor(private readonly d: RunLogDeps) {}

  /** Open a run, or return the open one of this kind. A lick all's queued cards are kept for its outcomes. */
  start(project: string, kind: RunKind, cards: RunCardRef[] = []): number {
    const open = this.open(project, kind);
    if (open) return open.id;
    this.d.db.run(
      "INSERT INTO run_summaries (project, kind, started_at, cards) VALUES (?, ?, ?, ?)",
      project,
      kind,
      this.d.now().toISOString(),
      JSON.stringify(cards),
    );
    return this.open(project, kind)?.id ?? 0;
  }

  /** An interview of the open lick all failed: its summary lists it (the last reason per card). */
  fail(project: string, kind: RunKind, card: string, why: string): void {
    const open = this.open(project, kind);
    if (!open) return;
    const failures = Failures.parse(JSON.parse(open.failures)).filter((f) => f.card !== card);
    failures.push({ card, why });
    this.d.db.run("UPDATE run_summaries SET failures = ? WHERE id = ?", JSON.stringify(failures), open.id);
  }

  /**
   * End the open run of this kind and freeze its summary. Resolves with it, or null when none was open (or another
   * call ended it first). The run counts as ended at once, so a second call never ends it twice; if what it is
   * built from cannot be read, the run stays open and the error is thrown.
   */
  async end(project: string, kind: RunKind): Promise<RunSummary | null> {
    const open = this.open(project, kind);
    if (!open) return null;
    const endedAt = this.d.now().toISOString();
    this.d.db.run("UPDATE run_summaries SET ended_at = ? WHERE id = ?", endedAt, open.id);
    const record: RunRecord = {
      id: open.id,
      project,
      kind,
      startedAt: open.started_at,
      endedAt,
      cards: Cards.parse(JSON.parse(open.cards)),
      failures: Failures.parse(JSON.parse(open.failures)),
    };
    let facts: RunFacts;
    try {
      facts = await this.d.facts(project, { since: open.started_at, until: endedAt });
    } catch (e) {
      // Still open, so the next end (or start, which continues it) tries again.
      this.d.db.run("UPDATE run_summaries SET ended_at = NULL WHERE id = ?", open.id);
      throw new Error(
        `could not summarise ${kind} run ${open.id} of ${project}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    const summary = buildRunSummary(record, facts);
    this.d.db.run("UPDATE run_summaries SET summary = ? WHERE id = ?", JSON.stringify(summary), open.id);
    return this.summary(project, open.id);
  }

  /** An ended run's summary with the digest items still open behind its entries; null when there is none. */
  async summary(project: string, id: number): Promise<RunSummary | null> {
    const row = this.d.db.get<Row>("SELECT * FROM run_summaries WHERE id = ? AND project = ?", id, project);
    if (!row?.summary) return null;
    const stored = RunSummary.parse(JSON.parse(row.summary));
    return { ...withDigestItems(stored, await this.d.items(project)), seen: row.seen_at !== null };
  }

  /** Ended runs the user has not seen, oldest first. */
  unseen(): UnseenRun[] {
    return this.d.db
      .all<Row>(
        "SELECT * FROM run_summaries WHERE summary IS NOT NULL AND seen_at IS NULL ORDER BY ended_at, id",
      )
      .map((r) => ({ id: r.id, project: r.project, kind: r.kind, endedAt: r.ended_at ?? r.started_at }));
  }

  /** The user saw the summary: it does not open by itself again. False when there is no such ended run. */
  markSeen(project: string, id: number): boolean {
    const row = this.d.db.get<Row>("SELECT * FROM run_summaries WHERE id = ? AND project = ?", id, project);
    if (!row?.summary) return false;
    if (row.seen_at === null)
      this.d.db.run("UPDATE run_summaries SET seen_at = ? WHERE id = ?", this.d.now().toISOString(), id);
    return true;
  }

  private open(project: string, kind: RunKind): Row | undefined {
    return this.d.db.get<Row>(
      "SELECT * FROM run_summaries WHERE project = ? AND kind = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1",
      project,
      kind,
    );
  }
}
