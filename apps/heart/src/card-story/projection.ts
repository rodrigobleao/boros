import {
  CardStory,
  EVENT_DATA,
  type LoggedEvent,
  type StoryFinding,
  type StoryFollowUp,
  type StoryMerge,
  type StoryStatusChange,
  type StoryStop,
} from "@boros/shared";
import { cardHistory } from "../attempts/history";
import type { Db } from "../db/database";
import type { EventConsumers } from "../events/consumers";
import { CardStops } from "../pipeline/card-stops";
import { findingOfKey } from "../pipeline/recovery";
import { cardTimeline } from "../timeline/read-model";

/** The consumer's name in `event_consumers`: its cursor is what makes the projection survive a restart. */
export const CARD_STORY_CONSUMER = "card-story";

const keyOf = (project: string, card: string): string => `card-story:${project}/${card}`;
const KEY_PREFIX = "card-story:";

/** The ids a card has had (ADR 0035): its current one and the old ones its events were logged under. */
const ids = (db: Db, project: string, card: string): string[] => [
  card,
  ...db
    .all<{ alias: string }>("SELECT alias FROM card_aliases WHERE project = ? AND id = ?", project, card)
    .map((r) => r.alias),
];
const marks = (list: readonly unknown[]): string => list.map(() => "?").join(", ");

function statusChanges(db: Db, project: string, card: string): StoryStatusChange[] {
  const all = ids(db, project, card);
  return db
    .all<{ at: string; data: string }>(
      `SELECT at, data FROM events WHERE project = ? AND card IN (${marks(all)}) AND kind = 'card.status_changed'
       ORDER BY seq`,
      project,
      ...all,
    )
    .flatMap((row) => {
      const data = EVENT_DATA["card.status_changed"].safeParse(JSON.parse(row.data));
      return data.success ? [{ at: row.at, ...data.data }] : [];
    });
}

function stopsOf(db: Db, project: string, card: string): StoryStop[] {
  return new CardStops(db).list(project, card).map((s) => ({
    cause: s.cause,
    reason: s.reason,
    attempt: s.attempt,
    stoppedAt: s.stoppedAt,
    plan: s.plan,
    dueAt: s.dueAt,
    planNote: s.planNote,
    resumedAt: s.resumedAt,
    ended: s.ended,
    endedAt: s.endedAt,
    backfilled: s.backfilled,
  }));
}

function findingsOf(db: Db, project: string, card: string): StoryFinding[] {
  const all = ids(db, project, card);
  return db
    .all<{
      pr: number;
      id: number;
      state: StoryFinding["state"];
      file: string | null;
      line: string | null;
      summary: string;
      rule: string | null;
      evidence: string | null;
      why: string | null;
      opened_round: number;
      updated_round: number;
    }>(
      `SELECT * FROM review_findings WHERE project = ? AND card IN (${marks(all)}) ORDER BY pr, id`,
      project,
      ...all,
    )
    .map((r) => ({
      pr: r.pr,
      id: r.id,
      state: r.state,
      file: r.file,
      line: r.line,
      summary: r.summary,
      rule: r.rule,
      evidence: r.evidence,
      why: r.why,
      openedRound: r.opened_round,
      updatedRound: r.updated_round,
    }));
}

function mergeOf(db: Db, project: string, card: string): StoryMerge | null {
  const all = ids(db, project, card);
  const row = db.get<{
    conflict: number;
    merged_at: string;
    conflict_files: string;
    runs: number | null;
    rebases: number | null;
  }>(
    `SELECT * FROM merge_outcomes WHERE project = ? AND card_id IN (${marks(all)}) ORDER BY seq DESC LIMIT 1`,
    project,
    ...all,
  );
  const merged = db.get<{ data: string }>(
    `SELECT data FROM events WHERE project = ? AND card IN (${marks(all)}) AND kind = 'card.merged'
     ORDER BY seq DESC LIMIT 1`,
    project,
    ...all,
  );
  const pr = merged ? EVENT_DATA["card.merged"].safeParse(JSON.parse(merged.data)) : null;
  if (!row) return null;
  let files: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.conflict_files);
    if (Array.isArray(parsed)) files = parsed.filter((f): f is string => typeof f === "string");
  } catch {
    // A row written by hand or damaged: it names no files.
  }
  return {
    pr: pr?.success ? pr.data.pr : null,
    mergedAt: row.merged_at,
    conflict: row.conflict !== 0,
    conflictFiles: files,
    runs: row.runs,
    rebases: row.rebases,
  };
}

/** Cards filed from what this card found (the kv mark of FIX-218) and the sweep items it left. */
function followUpsOf(db: Db, project: string, card: string): StoryFollowUp[] {
  const marked = db
    .all<{ key: string }>(
      "SELECT key FROM kv WHERE key LIKE ? ESCAPE '\\' AND value = ? ORDER BY key",
      `${findingOfKey(project, "").replace(/[\\%_]/g, "\\$&")}%`,
      card,
    )
    .map((r) => r.key.slice(findingOfKey(project, "").length));
  const cards = marked.map((id): StoryFollowUp => {
    const row = db.get<{ status: string; json: string }>(
      "SELECT status, json FROM cards WHERE project = ? AND id = ?",
      project,
      id,
    );
    let title: string | null = null;
    try {
      const parsed: unknown = row ? JSON.parse(row.json) : null;
      if (parsed && typeof parsed === "object" && "title" in parsed && typeof parsed.title === "string")
        title = parsed.title;
    } catch {
      // A damaged cache row has no title to show.
    }
    return { kind: "card", ref: id, title, status: row?.status ?? null };
  });
  const sweeps = db
    .all<{ id: number; title: string; status: string }>(
      "SELECT id, title, status FROM sweep_items WHERE project = ? AND card_id = ? ORDER BY id",
      project,
      card,
    )
    .map((r): StoryFollowUp => ({ kind: "sweep", ref: String(r.id), title: r.title, status: r.status }));
  return [...cards, ...sweeps];
}

function phasesOf(db: Db, project: string, card: string, now: Date) {
  return cardTimeline(db, project, card, now).attempts.flatMap((a) =>
    a.phases.map((p) => ({ ...p, attempt: a.attempt })),
  );
}

/** Builds a card's whole story from the log and what the heart recorded beside it; `now` closes open phases. */
export function buildStory(db: Db, project: string, card: string, now: Date, seq: number): CardStory {
  return CardStory.parse({
    project,
    card,
    seq,
    attempts: cardHistory(db, project, card).attempts,
    phases: phasesOf(db, project, card, now),
    statusChanges: statusChanges(db, project, card),
    stops: stopsOf(db, project, card),
    reviewFindings: findingsOf(db, project, card),
    merge: mergeOf(db, project, card),
    followUps: followUpsOf(db, project, card),
  });
}

/**
 * The one read model of a card (ADR 0088): a consumer of the event log keeps each card's story in the kv table,
 * rebuilt from the card's events whenever one arrives. Its cursor in `event_consumers` carries it over a restart;
 * `rebuild` sends it back to the oldest event.
 */
export class CardStories {
  constructor(private readonly db: Db) {}

  /** The consumer's handler: idempotent, so an event seen twice after a restart changes nothing. */
  handle = (event: LoggedEvent): void => {
    if (event.card === null) return;
    const current =
      this.db.get<{ id: string }>(
        "SELECT id FROM card_aliases WHERE project = ? AND alias = ?",
        event.project,
        event.card,
      )?.id ?? event.card;
    this.db.kvSet(
      keyOf(event.project, current),
      JSON.stringify(buildStory(this.db, event.project, current, new Date(event.at), event.seq)),
    );
  };

  /**
   * The stored story with what depends on the moment of reading made current: open phases are measured (and their
   * tokens summed) up to `now`, and follow-ups show the status they have now, which no event of this card announces.
   * Null when no event of the card has been projected.
   */
  read(project: string, card: string, now: Date = new Date()): CardStory | null {
    const raw = this.db.kvGet(keyOf(project, card));
    if (raw === null) return null;
    const story = CardStory.safeParse(JSON.parse(raw));
    if (!story.success) return null;
    return CardStory.parse({
      ...story.data,
      phases: phasesOf(this.db, project, card, now),
      followUps: followUpsOf(this.db, project, card),
    });
  }

  /** Forgets every story and reads the log again from its oldest event. */
  rebuild(consumers: EventConsumers): void {
    this.db.run("DELETE FROM kv WHERE key LIKE ?", `${KEY_PREFIX}%`);
    consumers.rewind(CARD_STORY_CONSUMER);
  }
}

/** Registers the card story's consumer once per heart; calling it again changes nothing. */
export function watchCardStories(consumers: EventConsumers, db: Db): CardStories {
  const stories = new CardStories(db);
  if (!consumers.has(CARD_STORY_CONSUMER)) consumers.register(CARD_STORY_CONSUMER, stories.handle);
  return stories;
}
