import type { DatabaseSync } from "node:sqlite";
import { type Instant, type KeptTrouble, KeptTroubleSchema } from "@boros/kernel";
import { z } from "zod";

// why: a database of an earlier version has no table of troubles, and keeps none until it is brought up to date; held by "brings a database of the seventh version up to date: it keeps no trouble, then keeps the ones it is given"
export const TABLE_OF_OPEN_TROUBLES = `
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

function troubleFromRow(row: unknown): KeptTrouble {
  const { about, words, first_told: firstTold, last_told: lastTold } = TroubleRowSchema.parse(row);
  return KeptTroubleSchema.parse({ about, words, firstTold, lastTold });
}

export function selectKeptTroubles(db: DatabaseSync): KeptTrouble[] {
  return db
    .prepare("select about, words, first_told, last_told from troubles order by first_told, about, words")
    .all()
    .map(troubleFromRow);
}

export function replaceTroublesOfThing(
  db: DatabaseSync,
  about: string,
  troubles: readonly KeptTrouble[],
): void {
  const stray = troubles.find((trouble) => trouble.about !== about);
  if (stray) throw new Error(`A trouble about ${stray.about} is not one about ${about}.`);
  db.prepare("delete from troubles where about = ?").run(about);
  const insert = db.prepare(
    "insert into troubles (about, words, first_told, last_told) values (?, ?, ?, ?) on conflict (about, words) do update set first_told = excluded.first_told, last_told = excluded.last_told",
  );
  for (const { words, firstTold, lastTold } of troubles) insert.run(about, words, firstTold, lastTold);
}

export function deleteTroublesLastToldBefore(db: DatabaseSync, before: Instant): void {
  db.prepare("delete from troubles where last_told < ?").run(before);
}
