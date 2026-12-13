import {
  type CardStatus,
  CardTimeline,
  EVENT_DATA,
  type TimelineAttempt,
  type TimelinePhase,
} from "@boros/shared";
import { cardHistory } from "../attempts/history";
import type { Db } from "../db/database";
import { backfillPhases, cardSessions, kindOf, type PhaseDraft, type SessionSpan } from "./backfill";
import { addTokens, NO_TOKENS, phaseUsage } from "./tokens";

/** Statuses that are not a stretch of the card's run: it has not started, or it is over. */
const OUTSIDE: readonly CardStatus[] = ["backlog", "done", "cancelled"];

interface Change {
  at: string;
  from: CardStatus | null;
  to: CardStatus;
}

/** The card's status changes, oldest first, including those logged under an old id (ADR 0035). */
function statusChanges(db: Db, project: string, card: string): Change[] {
  return db
    .all<{ at: string; data: string }>(
      `SELECT at, data FROM events
       WHERE project = ? AND (card = ? OR card IN (SELECT alias FROM card_aliases WHERE project = ? AND id = ?))
         AND kind = 'card.status_changed'
       ORDER BY seq`,
      project,
      card,
      project,
      card,
    )
    .flatMap((row) => {
      const data = EVENT_DATA["card.status_changed"].safeParse(JSON.parse(row.data));
      return data.success ? [{ at: row.at, ...data.data }] : [];
    });
}

/** One phase per status the card stayed in; a change that does not follow the one before marks a gap in the log. */
function recordedPhases(changes: readonly Change[]): PhaseDraft[] {
  const phases: PhaseDraft[] = [];
  changes.forEach((change, i) => {
    if (OUTSIDE.includes(change.to)) return;
    const prev = changes[i - 1];
    const gap = prev !== undefined && change.from !== null && prev.to !== change.from;
    phases.push({
      status: change.to,
      kind: kindOf(change.to),
      start: change.at,
      end: changes[i + 1]?.at ?? null,
      backfilled: gap,
    });
  });
  return phases;
}

const overlaps = (s: SessionSpan, p: PhaseDraft): boolean =>
  s.startedAt <= (p.end ?? "9999") && (s.endedAt === null || s.endedAt >= p.start);

function fill(
  db: Db,
  project: string,
  card: string,
  draft: PhaseDraft,
  all: SessionSpan[],
  now: Date,
): TimelinePhase {
  const sessions = draft.kind === "working" ? all.filter((s) => overlaps(s, draft)) : [];
  const usage = phaseUsage(
    db,
    project,
    card,
    sessions.map((s) => s.id),
    draft.start,
    draft.end,
  );
  const durationMs = Math.max(0, Date.parse(draft.end ?? now.toISOString()) - Date.parse(draft.start));
  return {
    status: draft.status,
    kind: draft.kind,
    start: draft.start,
    end: draft.end,
    durationMs,
    runtime: sessions[0]?.runtime ?? null,
    model: usage.model,
    sessions: sessions.map((s) => s.id),
    tokens: usage.tokens,
    costUsd: usage.costUsd,
    backfilled: draft.backfilled,
  };
}

/**
 * The interview phases (lick): one per card-chat head session that spent tokens, from its first to its last call (or
 * its end). The interview comes before the card is Ready, so its status is `backlog`. Tokens come from the ledger by
 * session: the head's calls need not carry the card.
 */
function interviewPhases(db: Db, project: string, card: string, now: Date): TimelinePhase[] {
  // A card chat's head session carries no card of its own: head_chats names it (its ledger rows carry the card).
  const heads = db.all<{ id: string; runtime: string; started_at: string; ended_at: string | null }>(
    `SELECT s.id, s.runtime, s.started_at, s.ended_at FROM sessions s
     WHERE s.kind = 'head' AND s.project = ?
       AND (s.card_id = ? OR s.id IN (SELECT session_id FROM head_chats WHERE project = ? AND kind = 'card' AND card_id = ?))
     ORDER BY s.started_at, s.rowid`,
    project,
    card,
    project,
    card,
  );
  return heads.flatMap((s) => {
    const row = db.get<{
      input: number | null;
      output: number | null;
      cache_read: number | null;
      cache_write: number | null;
      cost: number | null;
      unknown: number | null;
      calls: number;
      first_at: string | null;
      last_at: string | null;
      model: string | null;
    }>(
      `SELECT SUM(input_tokens) AS input, SUM(output_tokens) AS output,
              SUM(cache_read_input_tokens) AS cache_read, SUM(cache_creation_input_tokens) AS cache_write,
              SUM(cost_usd) AS cost, SUM(cost_usd IS NULL) AS unknown, COUNT(*) AS calls,
              MIN(at) AS first_at, MAX(at) AS last_at,
              (SELECT request_model FROM llm_calls c WHERE c.session_id = ? ORDER BY c.at, c.seq LIMIT 1) AS model
       FROM llm_calls WHERE session_id = ?`,
      s.id,
      s.id,
    );
    if (!row || row.calls === 0 || row.first_at === null) return [];
    const start = [s.started_at, row.first_at].sort()[0] ?? s.started_at;
    const end = s.ended_at ?? row.last_at;
    return [
      {
        status: "backlog" as const,
        kind: "working" as const,
        start,
        end,
        durationMs: Math.max(0, Date.parse(end ?? now.toISOString()) - Date.parse(start)),
        runtime: s.runtime,
        model: row.model,
        sessions: [s.id],
        tokens: {
          input: row.input ?? 0,
          output: row.output ?? 0,
          cacheRead: row.cache_read ?? 0,
          cacheWrite: row.cache_write ?? 0,
        },
        costUsd: (row.unknown ?? 0) > 0 ? null : (row.cost ?? 0),
        backfilled: false,
      },
    ];
  });
}

/**
 * A card's timeline (HEART-71): its phases, derived when read from the event log (status changes), the sessions and the
 * usage ledger, grouped by attempt. Nothing is stored. Sessions the events do not cover (a card that ran before status
 * changes were logged) are backfilled best effort and marked so. `now` closes the duration of open phases.
 */
export function cardTimeline(db: Db, project: string, card: string, now: Date = new Date()): CardTimeline {
  const sessions = cardSessions(db, project, card);
  const recorded = recordedPhases(statusChanges(db, project, card));
  const drafts = [...recorded, ...backfillPhases(sessions, recorded)].sort((a, b) =>
    a.start.localeCompare(b.start),
  );
  const phases = [
    ...drafts.map((d) => fill(db, project, card, d, sessions, now)),
    ...interviewPhases(db, project, card, now),
  ].sort((a, b) => a.start.localeCompare(b.start));

  // Attempts oldest first; a phase belongs to the last attempt that started before it (or the first).
  const starts = cardHistory(db, project, card)
    .attempts.map((a) => a.startedAt)
    .reverse();
  const groups = new Map<number, TimelinePhase[]>();
  for (const phase of phases) {
    const later = starts.findLastIndex((s) => s <= phase.start);
    const n = Math.max(later, 0) + 1;
    groups.set(n, [...(groups.get(n) ?? []), phase]);
  }
  const attempts: TimelineAttempt[] = [...groups]
    .sort(([a], [b]) => a - b)
    .map(([attempt, list]) => {
      const first = list[0];
      const open = list.some((p) => p.end === null);
      const end = open
        ? null
        : (list.reduce((m, p) => (p.end !== null && p.end > m ? p.end : m), "") as string);
      const start = first?.start ?? now.toISOString();
      return {
        attempt,
        start,
        end,
        durationMs: Math.max(0, Date.parse(end ?? now.toISOString()) - Date.parse(start)),
        phases: list,
      };
    });

  const sum = (kind?: "working" | "waiting") =>
    phases.filter((p) => kind === undefined || p.kind === kind).reduce((n, p) => n + p.durationMs, 0);
  return CardTimeline.parse({
    project,
    card,
    attempts,
    totals: {
      durationMs: sum(),
      workingMs: sum("working"),
      waitingMs: sum("waiting"),
      tokens: phases.reduce((t, p) => addTokens(t, p.tokens), NO_TOKENS),
      costUsd: phases.some((p) => p.costUsd === null)
        ? null
        : phases.reduce((n, p) => n + (p.costUsd ?? 0), 0),
    },
  });
}
