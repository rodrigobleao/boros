import type { CardMigration } from "@boros/shared";
import type { Db } from "../db/database";

export interface MigrationRecord {
  finishedAt: string | null;
  /** When a run that left failures is tried again; null: now. */
  retryAt: string | null;
  /** Runs in a row that ended with something left to do. */
  rounds: number;
}

export type MigratedState = "pending" | "done" | "failed";

/** The progress of every project's card storage migration, kept across restarts (FIX-48). */
export class MigrationStore {
  constructor(private readonly db: Db) {}

  get(project: string): MigrationRecord | null {
    const row = this.db.get<{ finished_at: string | null; retry_at: string | null; rounds: number }>(
      "SELECT finished_at, retry_at, rounds FROM card_migrations WHERE project = ?",
      project,
    );
    return row ? { finishedAt: row.finished_at, retryAt: row.retry_at, rounds: row.rounds } : null;
  }

  /**
   * Start or continue a project's migration over the cards it has now: new ones are pending, those done or failed
   * stay so, and those gone leave. After a finished migration it starts over.
   */
  begin(project: string, cards: string[], at: string): void {
    this.db.tx(() => {
      if (this.get(project)?.finishedAt) {
        this.db.run("DELETE FROM card_migrations WHERE project = ?", project);
        this.db.run("DELETE FROM card_migration_cards WHERE project = ?", project);
      }
      this.db.run(
        "INSERT INTO card_migrations (project, started_at) VALUES (?, ?) ON CONFLICT(project) DO UPDATE SET retry_at = NULL",
        project,
        at,
      );
      const now = new Set(cards);
      for (const { card } of this.cards(project))
        if (!now.has(card))
          this.db.run("DELETE FROM card_migration_cards WHERE project = ? AND card_id = ?", project, card);
      for (const card of cards)
        this.db.run(
          "INSERT INTO card_migration_cards (project, card_id, state) VALUES (?, ?, 'pending') ON CONFLICT DO NOTHING",
          project,
          card,
        );
    });
  }

  cards(project: string): Array<{ card: string; state: MigratedState; error: string | null }> {
    return this.db.all<{ card: string; state: MigratedState; error: string | null }>(
      "SELECT card_id AS card, state, error FROM card_migration_cards WHERE project = ? ORDER BY rowid",
      project,
    );
  }

  done(project: string, card: string): void {
    this.mark(project, card, "done", null);
  }

  failed(project: string, card: string, error: string): void {
    this.mark(project, card, "failed", error.slice(0, 300));
  }

  private mark(project: string, card: string, state: MigratedState, error: string | null): void {
    this.db.run(
      "UPDATE card_migration_cards SET state = ?, error = ? WHERE project = ? AND card_id = ?",
      state,
      error,
      project,
      card,
    );
  }

  pause(project: string, retryAt: string, at: string): void {
    this.db.run(
      `INSERT INTO card_migrations (project, started_at, retry_at, rounds) VALUES (?, ?, ?, 1)
       ON CONFLICT(project) DO UPDATE SET retry_at = excluded.retry_at, rounds = rounds + 1`,
      project,
      at,
      retryAt,
    );
  }

  finish(project: string, at: string): void {
    this.db.run(
      "UPDATE card_migrations SET finished_at = ?, retry_at = NULL, rounds = 0 WHERE project = ?",
      at,
      project,
    );
  }

  /** Every migration not finished, as the user sees it. */
  unfinished(): CardMigration[] {
    return this.db
      .all<{ project: string; retry_at: string | null }>(
        "SELECT project, retry_at FROM card_migrations WHERE finished_at IS NULL ORDER BY project",
      )
      .map(({ project, retry_at }) => {
        const cards = this.cards(project);
        return {
          project,
          total: cards.length,
          done: cards.filter((c) => c.state === "done").length,
          failures: cards.flatMap((c) =>
            c.state === "failed" ? [{ card: c.card, error: c.error ?? "unknown error" }] : [],
          ),
          retryAt: retry_at,
        };
      });
  }
}
