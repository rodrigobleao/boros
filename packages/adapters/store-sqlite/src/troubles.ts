import type { DatabaseSync } from "node:sqlite";
import { type Instant, type KeptTrouble, KeptTroubleSchema } from "@boros/kernel";
import { z } from "zod";

/**
 * What goes wrong and stops no work used to be told on the error output and nowhere else, so an
 * owner who looked at boros saw work that did not move and not why. The troubles that are open are
 * kept here, so that they are shown and survive a restart. They are no part of the log: no event
 * tells of them, and a trouble of a thing is kept until it is told no more or no longer told at all.
 * There is one row for each trouble of a thing, and its instants are milliseconds since the epoch
 * like every instant. The table stays small, a few rows for each thing that something is wrong with,
 * so it has no index besides its key.
 */
export const THE_OPEN_TROUBLES = `
create table troubles (
  about text not null,
  words text not null,
  first_told integer not null,
  last_told integer not null,
  primary key (about, words)
) strict;
`;

const TroubleRowSchema = z.object({
  about: z.string(),
  words: z.string(),
  first_told: z.number(),
  last_told: z.number(),
});

/** A row is outside data like any other, so it is parsed again as it is read. */
function troubleIn(row: unknown): KeptTrouble {
  const { about, words, first_told: firstTold, last_told: lastTold } = TroubleRowSchema.parse(row);
  return KeptTroubleSchema.parse({ about, words, firstTold, lastTold });
}

export function keptTroubles(db: DatabaseSync): KeptTrouble[] {
  return db
    .prepare("select about, words, first_told, last_told from troubles order by first_told, about, words")
    .all()
    .map(troubleIn);
}

export function keepTroubles(db: DatabaseSync, about: string, troubles: readonly KeptTrouble[]): void {
  const stray = troubles.find((trouble) => trouble.about !== about);
  if (stray) throw new Error(`A trouble about ${stray.about} is not one about ${about}.`);
  db.prepare("delete from troubles where about = ?").run(about);
  // The same words given twice are one trouble, as they were last given.
  const insert = db.prepare(
    "insert into troubles (about, words, first_told, last_told) values (?, ?, ?, ?) on conflict (about, words) do update set first_told = excluded.first_told, last_told = excluded.last_told",
  );
  for (const { words, firstTold, lastTold } of troubles) insert.run(about, words, firstTold, lastTold);
}

export function forgetTroubles(db: DatabaseSync, before: Instant): void {
  db.prepare("delete from troubles where last_told < ?").run(before);
}
