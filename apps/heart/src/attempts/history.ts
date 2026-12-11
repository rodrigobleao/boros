import { type AttemptOutcome, CardHistory, CardStatus, EVENT_DATA, type HistoryAttempt } from "@boros/shared";
import { z } from "zod";
import type { Db } from "../db/database";
import { STOPPED } from "../pipeline/runner/support";
import { maskSecrets } from "../transcripts/mask";
import { CardAttempts } from "./record";

/**
 * A card's attempts (HEART-69), read from the event log and the sessions; the runner's recorded rows (HEART-145) only
 * give a blocked attempt the reason no chat holds. An attempt is one run, from the card going In Progress until it
 * stops. A fang session outside every recorded run (from before status changes were recorded) is an attempt by
 * itself. `card` is the card's current id.
 */
export function cardHistory(db: Db, project: string, card: string): CardHistory {
  const changes = statusChanges(db, project, card);
  const sessions = db.all<SessionRow>(
    `SELECT id, started_at, ended_at FROM sessions
     WHERE project = ? AND card_id = ? AND kind = 'fang' ORDER BY started_at, rowid`,
    project,
    card,
  );
  const runs = recordedRuns(changes);
  const attempts: Draft[] = runs.map((run) => ({ ...run, sessions: [] }));
  for (const s of sessions) {
    const run = attempts.find(
      (a) => a.recorded && a.startedAt <= s.started_at && (a.endedAt === null || s.started_at <= a.endedAt),
    );
    if (run) run.sessions.push(s);
    else
      attempts.push({
        startedAt: s.started_at,
        endedAt: null,
        outcome: null,
        recorded: false,
        sessions: [s],
      });
  }
  attempts.sort((a, b) => a.startedAt.localeCompare(b.startedAt));

  const status = cardStatus(db, project, card);
  const stops = stopReasons(db, project, card);
  const recorded = new CardAttempts(db).list(project, card);
  const built = attempts.map((attempt, i): HistoryAttempt => {
    const next = attempts[i + 1]?.startedAt;
    const before = (time: string) => next === undefined || time < next;
    // boros tells why it stopped after the status moved, so a reason belongs to the attempt until the next starts.
    const reason = stops.findLast((s) => s.at >= attempt.startedAt && before(s.at))?.reason ?? null;
    const end = ending(attempt, {
      reason,
      // The card's status only speaks for its newest attempt.
      status: next === undefined ? status : null,
      close: changes.find((c) => c.at >= attempt.startedAt && before(c.at) && closing(c.to) !== null),
    });
    // A run that crashed before its fang started told no chat why: the runner's row did.
    const row = recorded.find(
      (r) => r.endedAt !== null && r.endedAt >= attempt.startedAt && before(r.endedAt),
    );
    return {
      startedAt: attempt.startedAt,
      ...end,
      reason: reason ?? (end.outcome === "blocked" ? (row?.reason ?? null) : null),
      sessions: attempt.sessions.map((s) => s.id),
    };
  });

  const ran = db.get(
    "SELECT 1 FROM sessions WHERE project = ? AND card_id = ? AND kind IN ('fang', 'chew') LIMIT 1",
    project,
    card,
  );
  return CardHistory.parse({ project, card, hasRun: ran !== undefined, attempts: built.reverse() });
}

interface SessionRow {
  id: string;
  started_at: string;
  ended_at: string | null;
}

interface Change {
  at: string;
  from: CardStatus | null;
  to: CardStatus;
}

interface Run {
  startedAt: string;
  endedAt: string | null;
  /** Null while no recorded change says how it turned out. */
  outcome: AttemptOutcome | null;
  /** Whether the status changes recorded it, rather than only a session. */
  recorded: boolean;
}

type Draft = Run & { sessions: SessionRow[] };

/** How an attempt turned out when its card moves to `status`; null when the run goes on. */
function closing(status: CardStatus): AttemptOutcome | null {
  if (status === "done" || status === "blocked" || status === "cancelled") return status;
  return status === "ready" || status === "backlog" ? "returned" : null;
}

/** The runs the status changes show, oldest first. */
function recordedRuns(changes: Change[]): Run[] {
  const runs: Run[] = [];
  let open: Run | null = null;
  for (const { at, from, to } of changes) {
    if (to === "in_progress") {
      // A card starting while a run is open: that run's stop was never recorded (a change made on GitHub).
      if (open && from !== null && closing(from) !== null)
        Object.assign(open, { endedAt: at, outcome: "ended" });
      else if (open) continue;
      open = { startedAt: at, endedAt: null, outcome: null, recorded: true };
      runs.push(open);
    } else if (open) {
      const outcome = closing(to);
      if (outcome === null) continue;
      Object.assign(open, { endedAt: at, outcome });
      open = null;
    }
  }
  return runs;
}

/** When and how an attempt ended, from the best that is known. */
function ending(
  attempt: Draft,
  known: { reason: string | null; status: CardStatus | null; close: Change | undefined },
): { endedAt: string | null; outcome: AttemptOutcome } {
  if (attempt.outcome) return { endedAt: attempt.endedAt, outcome: attempt.outcome };
  const { close, status, reason } = known;
  const closed = close && closing(close.to);
  if (close && closed) return { endedAt: close.at, outcome: closed };
  const last = attempt.sessions.at(-1);
  const stopped = status === null ? null : closing(status);
  // A recorded run is open until something says otherwise; a lone session, while it has not ended.
  const live = attempt.recorded ? stopped === null : last?.ended_at === null;
  if (live) return { endedAt: null, outcome: "running" };
  const outcome = reason === null ? stopped : "blocked";
  // `returned` is where a card waits to start again, not what a lone old session tells about its end.
  return {
    endedAt: last?.ended_at ?? null,
    outcome: outcome === null || (!attempt.recorded && outcome === "returned") ? "ended" : outcome,
  };
}

/** The card's status changes, oldest first, including those logged under an old id it had (ADR 0035). */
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
      // A status this release does not know (written before a rollback) is passed over, as the event log does.
      const data = EVENT_DATA["card.status_changed"].safeParse(JSON.parse(row.data));
      return data.success ? [{ at: row.at, ...data.data }] : [];
    });
}

function cardStatus(db: Db, project: string, card: string): CardStatus | null {
  const row = db.get<{ status: string }>(
    "SELECT status FROM cards WHERE project = ? AND id = ?",
    project,
    card,
  );
  const status = CardStatus.safeParse(row?.status);
  return status.success ? status.data : null;
}

const Stop = z.object({ at: z.string(), text: z.string() });

/** Every "boros stopped this card" reason told in the card's chats, oldest first, secrets masked. */
function stopReasons(db: Db, project: string, card: string): { at: string; reason: string }[] {
  return db
    .all(
      `SELECT m.at, m.text FROM sessions s JOIN messages m ON m.session_id = s.id
       WHERE s.project = ? AND s.card_id = ? AND m.role = 'system' AND m.text LIKE ?
       ORDER BY m.at, m.rowid`,
      project,
      card,
      `${STOPPED}%`,
    )
    .map((row) => {
      const { at, text } = Stop.parse(row);
      return { at, reason: maskSecrets(text.slice(STOPPED.length)) };
    });
}
