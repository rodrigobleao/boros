import type { DatabaseSync } from "node:sqlite";
import {
  MAX_OPEN_TROUBLES,
  type OpenTrouble,
  type OpenTroubleKeeper,
  OpenTroubleSchema,
  type SubjectOfTrouble,
  type WordsOfTrouble,
} from "@boros/application";

const DROP_OLDEST_PAST_THE_MOST_KEPT = `
delete from open_troubles where rowid in (
  select rowid from open_troubles
  order by since desc, about desc, place desc
  limit -1 offset ${MAX_OPEN_TROUBLES}
)`;

function readOpenTrouble(row: unknown): OpenTrouble[] {
  const trouble = OpenTroubleSchema.safeParse(row);
  return trouble.success ? [trouble.data] : [];
}

export class OpenTroublesInDatabase implements OpenTroubleKeeper {
  protected readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  replaceOpenTroubles({ kind, about }: SubjectOfTrouble, wrong: readonly WordsOfTrouble[]): void {
    this.db.prepare("delete from open_troubles where about = ?").run(about);
    const insert = this.db.prepare(
      "insert into open_troubles (about, place, kind, words, since) values (?, ?, ?, ?, ?)",
    );
    for (const [place, { words, since }] of wrong.entries()) insert.run(about, place, kind, words, since);
    this.db.exec(DROP_OLDEST_PAST_THE_MOST_KEPT);
  }

  dropOpenTroubles(): void {
    this.db.exec("delete from open_troubles");
  }

  openTroubles(): OpenTrouble[] {
    return this.db
      .prepare("select kind, about, words, since from open_troubles order by since, about, place")
      .all()
      .flatMap(readOpenTrouble);
  }
}
