import type { LoggedEvent, Narration } from "@boros/shared";
import type { Db } from "../db/database";
import { type Facts, factsOf, type Telling } from "./facts";

/** Name of the event consumer that narrates the log. */
export const NARRATOR_CONSUMER = "narrator";

/** kv key of the user's language (a BCP 47 tag); absent, narrations are written in English. */
export const NARRATOR_LANGUAGE_KEY = "narrator.language";

/** What the writing role is given: the event's structured fields and the facts, never a transcript. */
export interface NarrationInput {
  event: LoggedEvent;
  /** The user's language, a BCP 47 tag such as `pt-BR`. */
  language: string;
  /** The English facts the role puts in the user's language. */
  facts: Telling;
}

/** Writes a narration in `language`. It may throw or answer badly: the template then stands in. */
export type NarrationWriter = (input: NarrationInput) => Promise<Telling>;

export interface NarratorDeps {
  db: Db;
  /** The writing role; absent, every narration is the template. */
  write?: NarrationWriter;
  /** The user's language for an event's project. */
  language?: (event: LoggedEvent) => string;
  /** Told after a narration is stored. */
  added?: (narration: { id: number; project: string }) => void;
  warn?: (message: string) => void;
  now?: () => Date;
}

interface Row {
  id: number;
  event: number;
  project: string;
  card: string | null;
  kind: string;
  grp: string;
  language: string;
  what: string;
  why: string;
  did: string;
  source: "role" | "template";
  at: string;
}

const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const valid = (t: Telling | undefined): t is Telling => !!t && text(t.what) && text(t.why) && text(t.did);

/**
 * Narrates each event of the log once (boros#314): what happened, why, and what boros did or will do. It runs as a
 * consumer of the event log, so its cursor survives a restart, and it is idempotent: the event's `seq` is unique.
 * Routine events of a project within one hour share a group; any other event stands alone.
 */
export class Narrator {
  constructor(private readonly d: NarratorDeps) {}

  /** The group an event belongs to. */
  static groupOf(event: LoggedEvent, facts: Facts = factsOf(event)): string {
    return facts.routine ? `${event.project || "boros"}:${event.at.slice(0, 13)}` : `event:${event.seq}`;
  }

  /** Stores the narration of `event`, unless it already has one. */
  async narrate(event: LoggedEvent): Promise<void> {
    if (this.d.db.get("SELECT 1 AS x FROM narrations WHERE event = ?", event.seq)) return;
    const facts = factsOf(event);
    const language = this.d.language?.(event) || "en";
    let telling: Telling = facts;
    let source: "role" | "template" = "template";
    if (this.d.write) {
      try {
        const written = await this.d.write({ event, language, facts });
        if (valid(written)) {
          telling = { what: written.what, why: written.why, did: written.did };
          source = "role";
        } else this.d.warn?.(`narrator: the writing role gave an empty narration for event ${event.seq}`);
      } catch (e) {
        this.d.warn?.(`narrator: the writing role failed for event ${event.seq}: ${String(e)}`);
      }
    }
    // The template is English: it never claims the user's language.
    const stored = source === "template" ? "en" : language;
    this.d.db.run(
      `INSERT OR IGNORE INTO narrations(event, project, card, kind, grp, language, what, why, did, source, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      event.seq,
      event.project,
      event.card,
      event.kind,
      Narrator.groupOf(event, facts),
      stored,
      telling.what,
      telling.why,
      telling.did,
      source,
      (this.d.now?.() ?? new Date()).toISOString(),
    );
    const row = this.d.db.get<{ id: number }>("SELECT id FROM narrations WHERE event = ?", event.seq);
    if (row) this.d.added?.({ id: row.id, project: event.project });
  }

  /** A project's narrations, newest first; every project's when `project` is null. */
  list(project: string | null, limit = 100): Narration[] {
    const rows = this.d.db.all<Row>(
      `SELECT * FROM narrations ${project === null ? "" : "WHERE project = ?"} ORDER BY id DESC LIMIT ?`,
      ...(project === null ? [limit] : [project, limit]),
    );
    return rows.map((r) => ({
      id: r.id,
      event: r.event,
      project: r.project,
      card: r.card,
      kind: r.kind,
      group: r.grp,
      language: r.language,
      what: r.what,
      why: r.why,
      did: r.did,
      source: r.source,
      at: r.at,
    }));
  }
}
