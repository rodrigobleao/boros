import type { LoggedEvent, Narration } from "@boros/shared";
import type { Db } from "../db/database";
import { type Facts, factsOf, type Telling } from "./facts";
import { isEnglish } from "./language";

/** Name of the event consumer that narrates the log. */
export const NARRATOR_CONSUMER = "narrator";
/** kv: the id of the last narration the writing role was asked for, or that was left as its template for good. */
export const NARRATOR_WRITTEN_KEY = "narrator.written";
/** kv: when the writing role was last asked (ISO), so a restart does not ask it sooner. */
export const NARRATOR_ASKED_KEY = "narrator.askedAt";

/** The least time between two calls of the writing role. */
export const WRITE_EVERY_MS = 10 * 60_000;
/** The most distinct texts one call of the writing role is given. */
export const WRITE_BATCH = 40;
/** Narrations waiting beyond this many keep their template: the role never works through an old backlog. */
export const WRITE_BACKLOG = 400;

/** One text the writing role puts in the user's language; several narrations may share it. */
export interface NarrationItem {
  /** The kind of the event the text narrates. */
  kind: string;
  /** The English facts: what happened, why, and what boros did or will do. */
  facts: Telling;
}

/** What the writing role is given: the facts from the events' structured fields, never a transcript. */
export interface NarrationInput {
  /** The user's language, a BCP 47 tag such as `pt-BR`. */
  language: string;
  items: NarrationItem[];
}

/**
 * Writes narrations in `language`: one answer per item, in the items' order, null for one it could not write. It may
 * throw or answer badly: the template then stands.
 */
export type NarrationWriter = (input: NarrationInput) => Promise<Array<Telling | null>>;

export interface NarratorDeps {
  db: Db;
  /** The writing role; absent, every narration is the template. */
  write?: NarrationWriter;
  /** The user's language. */
  language?: () => string;
  /** May the writing role spend usage now? False while the usage budget is used up; absent, always. */
  mayWrite?: () => boolean;
  /** The least time between two calls of the writing role; {@link WRITE_EVERY_MS} when absent. */
  writeEveryMs?: number;
  /** Told after a narration is stored or rewritten. */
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
const valid = (t: Telling | null | undefined): t is Telling =>
  !!t && text(t.what) && text(t.why) && text(t.did);
/** A narration that stands alone has the group `event:<seq>`; any other group is a project's hour. */
const alone = (group: string): boolean => /^event:\d+$/.test(group);

/**
 * Narrates each event of the log once (boros#314): what happened, why, and what boros did or will do. It runs as a
 * consumer of the event log, so its cursor survives a restart, and it is idempotent: the event's `seq` is unique.
 * Routine events of a project within one hour share a group; any other event stands alone.
 *
 * Every narration is stored at once as its fixed English template. For another language the writing role rewrites
 * the stored narrations later, in batches, so the usage it spends does not grow with the number of events:
 *
 * | Narration state                         | Event                                   | Outcome                              |
 * | --------------------------------------- | --------------------------------------- | ------------------------------------ |
 * | none                                    | its event is read                       | template stored, waiting             |
 * | any                                     | its event is read again (duplicate)     | nothing changes                      |
 * | waiting (template, after the kv cursor) | the user's language is English, no role | template for good, cursor moves      |
 * | waiting                                 | usage budget used up, or asked < 10 min | stays waiting, the role is not asked |
 * | waiting, routine, its hour still open   | no notable narration waits              | stays waiting until the hour closes  |
 * | waiting                                 | the role answers it                     | rewritten (`role`), cursor moves     |
 * | waiting                                 | the role fails or answers it badly      | template for good, cursor moves      |
 * | waiting, being asked                    | restart before the answer (late answer) | still waiting: asked again when due  |
 * | waiting, more than 400 behind           | a batch is due                          | template for good, cursor moves      |
 */
export class Narrator {
  constructor(private readonly d: NarratorDeps) {}

  /** The group an event belongs to. */
  static groupOf(event: LoggedEvent, facts: Facts = factsOf(event)): string {
    return facts.routine ? `${event.project || "boros"}:${event.at.slice(0, 13)}` : `event:${event.seq}`;
  }

  /** Stores the narration of `event`, unless it already has one, then lets the writing role work when it is due. */
  async narrate(event: LoggedEvent): Promise<void> {
    this.store(event);
    await this.write();
  }

  private store(event: LoggedEvent): void {
    if (this.d.db.get("SELECT 1 AS x FROM narrations WHERE event = ?", event.seq)) return;
    const facts = factsOf(event);
    // The template is English: it never claims the user's language.
    this.d.db.run(
      `INSERT OR IGNORE INTO narrations(event, project, card, kind, grp, language, what, why, did, source, at)
       VALUES (?, ?, ?, ?, ?, 'en', ?, ?, ?, 'template', ?)`,
      event.seq,
      event.project,
      event.card,
      event.kind,
      Narrator.groupOf(event, facts),
      facts.what,
      facts.why,
      facts.did,
      this.now().toISOString(),
    );
    const row = this.d.db.get<{ id: number }>("SELECT id FROM narrations WHERE event = ?", event.seq);
    if (row) this.d.added?.({ id: row.id, project: event.project });
  }

  /**
   * Asks the writing role for the waiting narrations when a batch is due: at most one call per `writeEveryMs`, never
   * while the usage budget is used up, one text per distinct narration (a heartbeat repeated all hour is one text),
   * and for routine narrations only once their hour is over, so a narration group costs one call at most.
   */
  async write(): Promise<void> {
    const cursor = Number(this.d.db.kvGet(NARRATOR_WRITTEN_KEY) ?? 0) || 0;
    const language = this.d.language?.() || "en";
    const write = this.d.write;
    // English is the template's own language: nothing waits for the role.
    if (!write || isEnglish(language)) return this.settle(cursor);
    const now = this.now();
    const asked = Date.parse(this.d.db.kvGet(NARRATOR_ASKED_KEY) ?? "");
    const since = now.getTime() - asked;
    if (since >= 0 && since < (this.d.writeEveryMs ?? WRITE_EVERY_MS)) return;
    if (this.d.mayWrite && !this.d.mayWrite()) return;
    const from = this.dropBacklog(cursor);
    const waiting = this.d.db.all<Row>(
      "SELECT * FROM narrations WHERE id > ? AND source = 'template' ORDER BY id LIMIT ?",
      from,
      WRITE_BACKLOG,
    );
    const hour = `:${now.toISOString().slice(0, 13)}`;
    if (!waiting.some((r) => alone(r.grp) || !r.grp.endsWith(hour))) return;
    // Identical texts are asked once, and a batch holds a bounded number of them.
    const byText = new Map<string, Row[]>();
    let last = from;
    for (const row of waiting) {
      const key = JSON.stringify([row.what, row.why, row.did]);
      const same = byText.get(key);
      if (!same && byText.size >= WRITE_BATCH) break;
      if (same) same.push(row);
      else byText.set(key, [row]);
      last = row.id;
    }
    const batches = [...byText.values()];
    this.d.db.kvSet(NARRATOR_ASKED_KEY, now.toISOString());
    let answers: Array<Telling | null> = [];
    try {
      answers = await write({
        language,
        items: batches.map(([first]) => ({
          kind: first?.kind ?? "",
          facts: { what: first?.what ?? "", why: first?.why ?? "", did: first?.did ?? "" },
        })),
      });
      if (!Array.isArray(answers)) throw new Error("the answer is not a list");
    } catch (e) {
      answers = [];
      this.d.warn?.(`narrator: the writing role failed for ${batches.length} narration(s): ${String(e)}`);
    }
    const changed = new Map<string, number>();
    let bad = 0;
    this.d.db.tx(() => {
      batches.forEach((rows, i) => {
        const written = answers[i];
        if (!valid(written)) {
          bad += 1;
          return;
        }
        for (const row of rows) {
          this.d.db.run(
            "UPDATE narrations SET what = ?, why = ?, did = ?, language = ?, source = 'role' WHERE id = ? AND source = 'template'",
            written.what,
            written.why,
            written.did,
            language,
            row.id,
          );
          changed.set(row.project, row.id);
        }
      });
      this.d.db.kvSet(NARRATOR_WRITTEN_KEY, String(last));
    });
    if (bad > 0 && answers.length > 0)
      this.d.warn?.(`narrator: the writing role gave no narration for ${bad} of ${batches.length} text(s)`);
    for (const [project, id] of changed) this.d.added?.({ id, project });
  }

  /** Nothing waits for the role: the narrations stored so far keep their template, whatever the language later. */
  private settle(cursor: number): void {
    const newest = this.d.db.get<{ id: number | null }>("SELECT MAX(id) AS id FROM narrations")?.id ?? 0;
    if (newest > cursor) this.d.db.kvSet(NARRATOR_WRITTEN_KEY, String(newest));
  }

  /** Moves the cursor so that at most {@link WRITE_BACKLOG} narrations wait; the older ones keep their template. */
  private dropBacklog(cursor: number): number {
    const edge = this.d.db.get<{ id: number }>(
      "SELECT id FROM narrations WHERE id > ? AND source = 'template' ORDER BY id DESC LIMIT 1 OFFSET ?",
      cursor,
      WRITE_BACKLOG,
    );
    if (!edge) return cursor;
    this.d.db.kvSet(NARRATOR_WRITTEN_KEY, String(edge.id));
    return edge.id;
  }

  private now(): Date {
    return this.d.now?.() ?? new Date();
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
