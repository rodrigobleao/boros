import { existsSync } from "node:fs";
import { saidBy } from "@boros/application";
import { openWithoutWriting } from "./open-without-writing.ts";
import { SCHEMA_VERSION } from "./schema.ts";
import { readVersionIn } from "./tables-up-to-date.ts";
import { useDatabaseThenClose } from "./use-database.ts";

export type WhoReadsDatabase =
  | { readonly kind: "thisBoros" }
  | { readonly kind: "newerBorosAlone" }
  | { readonly kind: "notKnown"; readonly why: string };

export function findWhoReadsDatabase(path: string): WhoReadsDatabase {
  if (!existsSync(path)) return { kind: "thisBoros" };
  try {
    const version = useDatabaseThenClose(openWithoutWriting(path), readVersionIn);
    return { kind: version > SCHEMA_VERSION ? "newerBorosAlone" : "thisBoros" };
  } catch (failure) {
    return { kind: "notKnown", why: saidBy(failure) };
  }
}
