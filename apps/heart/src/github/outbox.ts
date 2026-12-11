import { randomUUID } from "node:crypto";
import type { Db } from "../db/database";

/**
 * The write outbox (ADR 0067): a comment is recorded before it is sent and forgotten once GitHub took it, so a comment
 * a killed heart left half-sent is sent at the next start. Each comment carries its entry's marker, an HTML comment
 * GitHub does not render, so the replay can tell a comment GitHub already took from one it never got: never twice.
 */
export interface OutboxEntry {
  id: string;
  repo: string;
  /** Issue or pull request number. */
  number: number;
  body: string;
  /** The process that wrote it: a replay only takes entries of earlier processes, never one still being sent. */
  boot: string;
  createdAt: string;
}

export interface OutboxStore {
  add(entry: OutboxEntry): void;
  remove(id: string): void;
  /** Entries left by processes other than `boot`, oldest first. */
  leftBy(boot: string): OutboxEntry[];
}

/** The marker a comment carries, appended to its body. */
export function outboxMarker(id: string): string {
  return `<!-- boros-outbox:${id} -->`;
}

export function newOutboxEntry(
  repo: string,
  number: number,
  body: string,
  boot: string,
  now: Date,
): OutboxEntry {
  return { id: randomUUID(), repo, number, body, boot, createdAt: now.toISOString() };
}

export class MemoryOutbox implements OutboxStore {
  readonly entries = new Map<string, OutboxEntry>();

  add(entry: OutboxEntry): void {
    this.entries.set(entry.id, entry);
  }

  remove(id: string): void {
    this.entries.delete(id);
  }

  leftBy(boot: string): OutboxEntry[] {
    return [...this.entries.values()].filter((e) => e.boot !== boot);
  }
}

interface OutboxRow {
  id: string;
  repo: string;
  number: number;
  body: string;
  boot: string;
  created_at: string;
}

/** The outbox in the heart's database (table github_outbox). */
export class DbOutbox implements OutboxStore {
  constructor(private readonly db: Db) {}

  add(e: OutboxEntry): void {
    this.db.run(
      "INSERT INTO github_outbox(id, repo, number, body, boot, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      e.id,
      e.repo,
      e.number,
      e.body,
      e.boot,
      e.createdAt,
    );
  }

  remove(id: string): void {
    this.db.run("DELETE FROM github_outbox WHERE id = ?", id);
  }

  leftBy(boot: string): OutboxEntry[] {
    return this.db
      .all<OutboxRow>("SELECT * FROM github_outbox WHERE boot != ? ORDER BY created_at, id", boot)
      .map((r) => ({
        id: r.id,
        repo: r.repo,
        number: r.number,
        body: r.body,
        boot: r.boot,
        createdAt: r.created_at,
      }));
  }
}
