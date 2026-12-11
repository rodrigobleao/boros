import { z } from "zod";
import type { Db } from "../db/database";
import type { BlockCause } from "../pipeline/recovery";
import { type Outcome, STOPPED } from "../pipeline/runner/support";
import { maskSecrets } from "../transcripts/mask";

/**
 * The card attempts the runner records (HEART-145): one row per attempt, opened when the card's run starts and closed
 * when it ends. A run that continues an unfinished one (after a restart, or held offline) closes the same row.
 */

/** How a recorded attempt ended; `returned` went back to Ready, `quota` was parked until the window resets. */
export const RECORDED_OUTCOMES = [
  "merged",
  "blocked",
  "review_changes",
  "conflict",
  "crash",
  "quota",
  "cancelled",
  "returned",
] as const;
export const RecordedOutcome = z.enum(RECORDED_OUTCOMES);
export type RecordedOutcome = z.infer<typeof RecordedOutcome>;

const Ids = z
  .string()
  .transform((text): unknown => JSON.parse(text))
  .pipe(z.array(z.string()));

const Row = z.object({
  started_at: z.string(),
  ended_at: z.string().nullable(),
  // An outcome a newer release wrote (before a rollback) reads as none.
  outcome: RecordedOutcome.nullable().catch(null),
  reason: z.string().nullable(),
  fang_sessions: Ids,
  chew_sessions: Ids,
});

export interface RecordedAttempt {
  startedAt: string;
  /** Null, like the outcome and the reason, while the attempt is unfinished. */
  endedAt: string | null;
  outcome: RecordedOutcome | null;
  reason: string | null;
  fangSessions: string[];
  chewSessions: string[];
}

const MAX_REASON = 400;
const MAX_FINDINGS = 3;

const flatten = (text: string): string => maskSecrets(text).replace(/\s+/g, " ").trim();
const sentences = (text: string): string[] => flatten(text).split(/(?<=[.!?]) /);
const capped = (text: string): string =>
  text.length > MAX_REASON ? `${text.slice(0, MAX_REASON - 1)}…` : text;

/** A reason as it is stored: its first two sentences, secrets masked. */
function shortReason(text: string): string {
  return capped(sentences(text).slice(0, 2).join(" "));
}

/** The review's main findings as one sentence: the start of each of the first ones. */
export function reviewReason(rounds: number, findings: string[]): string {
  const main = findings
    .slice(0, MAX_FINDINGS)
    .map((finding) => (sentences(finding)[0] ?? "").replace(/[.!?]+$/, ""));
  const more = findings.length - main.length;
  const rest = more > 0 ? ` (and ${more} more)` : "";
  return `Review still requests changes after ${rounds} rounds: ${main.join("; ")}${rest}.`;
}

/** The outcome of an attempt boros stopped for this cause. */
export function stopOutcome(cause: BlockCause): RecordedOutcome {
  if (cause === "review_exhausted") return "review_changes";
  return cause === "conflict" || cause === "crash" ? cause : "blocked";
}

/** What a run that noted nothing ended as; null leaves its attempt unfinished, for the run that continues it. */
function unnoted(result: Outcome | null): { outcome: RecordedOutcome; reason: string } | null {
  switch (result) {
    case "merged":
      return { outcome: "merged", reason: "Merged into the default branch." };
    case "blocked":
      return { outcome: "blocked", reason: "boros blocked the card; no reason was recorded." };
    case "cancelled":
      return { outcome: "cancelled", reason: "The card was cancelled." };
    case "dropped":
      return { outcome: "returned", reason: "Dropped from its approval batch: the card is back in Ready." };
    case null:
      return { outcome: "crash", reason: "The run ended with an error." };
    case "held":
    case "awaiting_approval":
    case "needs_decision":
      return null;
  }
}

interface Note {
  outcome?: RecordedOutcome;
  reason?: string;
  /** The review's findings: the reason of an attempt that ends on them, however boros words its stop. */
  findings?: string;
}

export class CardAttempts {
  /** What the running attempts have said about their end so far (project/card). */
  private readonly notes = new Map<string, Note>();

  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** A card's run starts: opens its attempt, unless an unfinished one is being continued. */
  begin(project: string, card: string): void {
    this.notes.delete(`${project}/${card}`);
    if (this.open(project, card)) return;
    this.db.run(
      "INSERT INTO card_attempts (project, card_id, started_at) VALUES (?, ?, ?)",
      project,
      card,
      this.now().toISOString(),
    );
  }

  /** Say how the running attempt ends. */
  note(project: string, card: string, outcome: RecordedOutcome, reason: string): void {
    const key = `${project}/${card}`;
    this.notes.set(key, { ...this.notes.get(key), outcome, reason });
  }

  /** What the review still asks: recorded as the reason only if the attempt ends for it. */
  reviewed(project: string, card: string, findings: string): void {
    const key = `${project}/${card}`;
    this.notes.set(key, { ...this.notes.get(key), findings });
  }

  /** The card's run ended with `result` (null: it threw): closes its attempt, unless another run continues it. */
  close(project: string, card: string, result: Outcome | null): void {
    const key = `${project}/${card}`;
    const note = this.notes.get(key);
    this.notes.delete(key);
    const open = this.open(project, card);
    if (!open) return;
    const fallback = note?.outcome ? null : unnoted(result);
    const outcome = note?.outcome ?? fallback?.outcome;
    if (!outcome) return;
    // A stop whose code only told the card's chat (a merge that found its branch gone) is read back from there.
    const told = fallback && outcome === "blocked" ? this.stopTold(project, card, open.started_at) : null;
    const findings = outcome === "review_changes" ? note?.findings : undefined;
    const reason = findings ?? note?.reason ?? told ?? fallback?.reason ?? "";
    this.db.run(
      `UPDATE card_attempts SET ended_at = ?, outcome = ?, reason = ?, fang_sessions = ?, chew_sessions = ?
       WHERE id = ?`,
      this.now().toISOString(),
      outcome,
      shortReason(reason),
      JSON.stringify(this.sessions(project, card, "fang", open.started_at)),
      JSON.stringify(this.sessions(project, card, "chew", open.started_at)),
      open.id,
    );
  }

  /** The card's attempts, newest first. */
  list(project: string, card: string): RecordedAttempt[] {
    return this.db
      .all("SELECT * FROM card_attempts WHERE project = ? AND card_id = ? ORDER BY id DESC", project, card)
      .map((row) => {
        const r = Row.parse(row);
        return {
          startedAt: r.started_at,
          endedAt: r.ended_at,
          outcome: r.outcome,
          reason: r.reason,
          fangSessions: r.fang_sessions,
          chewSessions: r.chew_sessions,
        };
      });
  }

  /** Whether the card has an unfinished attempt. */
  unfinished(project: string, card: string): boolean {
    return this.open(project, card) !== undefined;
  }

  private open(project: string, card: string): { id: number; started_at: string } | undefined {
    return this.db.get<{ id: number; started_at: string }>(
      `SELECT id, started_at FROM card_attempts
       WHERE project = ? AND card_id = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1`,
      project,
      card,
    );
  }

  /** The sessions of one kind alive at any time since `since`: a resumed one started before it. */
  private sessions(project: string, card: string, kind: "fang" | "chew", since: string): string[] {
    return this.db
      .all<{ id: string }>(
        `SELECT id FROM sessions WHERE project = ? AND card_id = ? AND kind = ?
           AND (started_at >= ? OR ended_at IS NULL OR ended_at > ?)
         ORDER BY started_at, rowid`,
        project,
        card,
        kind,
        since,
        since,
      )
      .map((r) => r.id);
  }

  private stopTold(project: string, card: string, since: string): string | null {
    const row = this.db.get<{ text: string }>(
      `SELECT m.text FROM sessions s JOIN messages m ON m.session_id = s.id
       WHERE s.project = ? AND s.card_id = ? AND m.role = 'system' AND m.at >= ? AND m.text LIKE ?
       ORDER BY m.at DESC, m.rowid DESC LIMIT 1`,
      project,
      card,
      since,
      `${STOPPED}%`,
    );
    return row ? row.text.slice(STOPPED.length) : null;
  }
}
