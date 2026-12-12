import type { CardStatus, PhaseKind } from "@boros/shared";
import type { Db } from "../db/database";

/** A phase before its usage is summed. */
export interface PhaseDraft {
  status: CardStatus;
  kind: PhaseKind;
  start: string;
  end: string | null;
  backfilled: boolean;
}

export interface SessionSpan {
  id: string;
  kind: string;
  runtime: string;
  startedAt: string;
  endedAt: string | null;
}

/** The statuses whose time is work; every other one is the card waiting. */
export const WORKING: readonly CardStatus[] = ["in_progress", "review"];

export const kindOf = (status: CardStatus): PhaseKind => (WORKING.includes(status) ? "working" : "waiting");

/** The fang and chew sessions of a card, oldest first. */
export function cardSessions(db: Db, project: string, card: string): SessionSpan[] {
  return db
    .all<{ id: string; kind: string; runtime: string; started_at: string; ended_at: string | null }>(
      `SELECT id, kind, runtime, started_at, ended_at FROM sessions
       WHERE project = ? AND card_id = ? AND kind IN ('fang', 'chew') ORDER BY started_at, rowid`,
      project,
      card,
    )
    .map((s) => ({
      id: s.id,
      kind: s.kind,
      runtime: s.runtime,
      startedAt: s.started_at,
      endedAt: s.ended_at,
    }));
}

/**
 * Phases for the sessions no recorded working phase covers (a card that ran before status changes were logged, or
 * whose log has gaps), best effort: a fang's time is `in_progress`, a chew's is `review`. They are marked backfilled.
 */
export function backfillPhases(
  sessions: readonly SessionSpan[],
  recorded: readonly PhaseDraft[],
): PhaseDraft[] {
  const covered = (s: SessionSpan) =>
    recorded.some(
      (p) => p.kind === "working" && p.start <= s.startedAt && (p.end === null || s.startedAt <= p.end),
    );
  return sessions
    .filter((s) => !covered(s))
    .map((s) => {
      const status: CardStatus = s.kind === "chew" ? "review" : "in_progress";
      return { status, kind: "working", start: s.startedAt, end: s.endedAt, backfilled: true };
    });
}
