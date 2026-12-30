import type { DatabaseSync } from "node:sqlite";
import { CheckOutOfTimeSchema, isRoundOfCheckNoted, type PlacesKeeper } from "@boros/application";
import { KeptPlacesSchema } from "@boros/kernel";
import { z } from "zod";
import { jsonIn } from "./rows.ts";

const FACT_OF_OPEN_PLACES = "open_places";
const FACT_OF_LAST_CHECK_OUT_OF_TIME = "last_check_out_of_time";

const FactRowSchema = z.object({ body: z.string() });

function readFactOfPlaces<Fact>(db: DatabaseSync, name: string, schema: z.ZodType<Fact>): Fact | undefined {
  const row = db.prepare("select body from facts_of_places where fact = ?").get(name);
  return row === undefined ? undefined : schema.safeParse(jsonIn(FactRowSchema.parse(row).body)).data;
}

function replaceFactOfPlaces(db: DatabaseSync, name: string, fact: unknown): void {
  db.prepare(
    "insert into facts_of_places (fact, body) values (?, ?) on conflict do update set body = excluded.body",
  ).run(name, JSON.stringify(fact));
}

export function keepFactsOfPlacesIn(db: DatabaseSync): PlacesKeeper {
  const lastCheckOutOfTime = () => readFactOfPlaces(db, FACT_OF_LAST_CHECK_OUT_OF_TIME, CheckOutOfTimeSchema);
  return {
    keepPlaces: (places) => replaceFactOfPlaces(db, FACT_OF_OPEN_PLACES, places),
    keptPlaces: () => readFactOfPlaces(db, FACT_OF_OPEN_PLACES, KeptPlacesSchema),
    noteCheckOutOfTime: (check) => {
      if (isRoundOfCheckNoted(lastCheckOutOfTime(), check)) return;
      replaceFactOfPlaces(db, FACT_OF_LAST_CHECK_OUT_OF_TIME, check);
    },
    lastCheckOutOfTime,
  };
}
