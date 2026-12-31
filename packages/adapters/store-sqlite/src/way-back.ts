import { linkSync, renameSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type RefusedUpdate, saidBy } from "@boros/application";
import { findCopyOfUpdate } from "./copy-of-update.ts";
import { forceToDisk, pathOfGivenUpStore, removeSideFilesOf } from "./files-beside-database.ts";
import { insertInstallationRecord } from "./installation-records.ts";
import { useDatabaseThenClose } from "./use-database.ts";

const ONE_FILE_ALONE = "pragma journal_mode = delete";
const HELD_BY_NO_OTHER = `pragma locking_mode = exclusive; ${ONE_FILE_ALONE}; begin exclusive;`;

export type EndOfPuttingCopyInPlace =
  { readonly kind: "inPlace" } | { readonly kind: "nothingMoved"; readonly why: string };

function writeRefusalInCopy(copy: string, refusal: RefusedUpdate): void {
  useDatabaseThenClose(new DatabaseSync(copy), (database) => {
    database.exec(ONE_FILE_ALONE);
    insertInstallationRecord(database, refusal);
  });
  removeSideFilesOf(copy);
}

function keepStoreAsGivenUp(database: string): void {
  const givenUp = pathOfGivenUpStore(database);
  rmSync(givenUp, { force: true });
  removeSideFilesOf(givenUp);
  linkSync(database, givenUp);
  forceToDisk(dirname(database));
}

function exchangeStoreForCopy(database: string, copy: string): void {
  useDatabaseThenClose(new DatabaseSync(database), (held) => {
    // why: a boros that opens the store before the exchange would write beside the copy after it, and the lock makes it fail instead; held by "keeps out a boros that opened the store right before the exchange"
    held.exec(HELD_BY_NO_OTHER);
    removeSideFilesOf(database);
    keepStoreAsGivenUp(database);
    renameSync(copy, database);
  });
}

export function putCopyInPlace(database: string, refusal: RefusedUpdate): EndOfPuttingCopyInPlace {
  const sought = findCopyOfUpdate(database, { left: refusal.running, taken: refusal.tried });
  if (sought.kind === "none") {
    if (sought.reason === "inPlaceAlready") return { kind: "inPlace" };
    return { kind: "nothingMoved", why: sought.why };
  }
  const { path } = sought.copy;
  try {
    writeRefusalInCopy(path, refusal);
    exchangeStoreForCopy(database, path);
  } catch (failure) {
    const why = `The copy ${path} was not put in the place of ${database}: ${saidBy(failure)}`;
    return { kind: "nothingMoved", why };
  }
  forceToDisk(dirname(database));
  return { kind: "inPlace" };
}
