import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { type MoveOfRuntime, saidBy } from "@boros/application";
import { findWhatIsNotWhole } from "./checkup.ts";
import { JOURNAL_SUFFIX, pathOfCopyBeforeVersion, pathOfGivenUpStore } from "./files-beside-database.ts";
import { openWithoutWriting } from "./open-without-writing.ts";
import { installationRecordIn } from "./rows.ts";
import { readVersionIn } from "./tables-up-to-date.ts";
import { useDatabaseThenClose } from "./use-database.ts";

const TABLES_OF_DATABASE = "select name from sqlite_schema";
const TABLE_OF_RECORDS = "select 1 from sqlite_schema where name = 'installation_records'";
const LAST_MOVE =
  "select body from installation_records where kind = 'runtimeMoved' order by position desc limit 1";

export type MoveToGiveUp = Pick<MoveOfRuntime, "left" | "taken">;

export type CopyOfUpdate = { readonly path: string; readonly move: MoveToGiveUp };

export type WhyNoCopyOfUpdate =
  "databaseUnreadable" | "missing" | "damaged" | "notEarlier" | "ofEarlierUpdate" | "inPlaceAlready";

export type CopyOfUpdateSought =
  | { readonly kind: "found"; readonly copy: CopyOfUpdate }
  | { readonly kind: "none"; readonly reason: WhyNoCopyOfUpdate; readonly why: string };

type LookAtStore = {
  readonly version: number;
  readonly notWhole: readonly string[];
  readonly isOfMove: boolean;
};

function isLastMoveIn(database: DatabaseSync, { left, taken }: MoveToGiveUp): boolean {
  if (database.prepare(TABLE_OF_RECORDS).get() === undefined) return false;
  const row = database.prepare(LAST_MOVE).get();
  const [last] = row === undefined ? [] : installationRecordIn(row);
  return last?.kind === "runtimeMoved" && last.left === left && last.taken === taken;
}

function undoWriteThatWasCut(copy: string): void {
  if (!existsSync(`${copy}${JOURNAL_SUFFIX}`)) return;
  useDatabaseThenClose(new DatabaseSync(copy), (database) => database.prepare(TABLES_OF_DATABASE).all());
}

function lookAtCopy(path: string, move: MoveToGiveUp): LookAtStore {
  // why: a boros that died as it wrote the refusal leaves a half-written copy, and its journal holds what makes it whole; held by "is found whole after a death in the middle of a write to it"
  undoWriteThatWasCut(path);
  return useDatabaseThenClose(openWithoutWriting(path), (database) => ({
    version: readVersionIn(database),
    notWhole: findWhatIsNotWhole(database),
    isOfMove: isLastMoveIn(database, move),
  }));
}

function sayNoCopy(reason: WhyNoCopyOfUpdate, why: string): CopyOfUpdateSought {
  return { kind: "none", reason, why };
}

function sayWhyNoCopyIsThere(database: string, version: number, move: MoveToGiveUp): CopyOfUpdateSought {
  const path = pathOfCopyBeforeVersion(database, version);
  const missing = `There is no copy of the database from before version ${version}, at ${path}.`;
  const givenUp = pathOfGivenUpStore(database);
  if (!existsSync(givenUp)) return sayNoCopy("missing", missing);
  try {
    const isOfMove = useDatabaseThenClose(openWithoutWriting(database), (held) => isLastMoveIn(held, move));
    const gaveWayToCopy = useDatabaseThenClose(
      openWithoutWriting(givenUp),
      (kept) => isLastMoveIn(kept, move) && readVersionIn(kept) > version,
    );
    if (!isOfMove || !gaveWayToCopy) return sayNoCopy("missing", missing);
  } catch (failure) {
    const unread = `Whether the store given up, ${givenUp}, is the one of this update cannot be read: ${saidBy(failure)}`;
    return sayNoCopy("missing", `${missing} ${unread}`);
  }
  return sayNoCopy("inPlaceAlready", `The copy made by this update is in place already, at ${database}.`);
}

export function findCopyOfUpdate(database: string, move: MoveToGiveUp): CopyOfUpdateSought {
  let version: number;
  try {
    version = useDatabaseThenClose(openWithoutWriting(database), readVersionIn);
  } catch (failure) {
    return sayNoCopy(
      "databaseUnreadable",
      `Which copy belongs to the database ${database} is not known, since it does not open as one: ${saidBy(failure)}`,
    );
  }
  const path = pathOfCopyBeforeVersion(database, version);
  if (!existsSync(path)) return sayWhyNoCopyIsThere(database, version, move);
  let seen: LookAtStore;
  try {
    seen = lookAtCopy(path, move);
  } catch (failure) {
    return sayNoCopy("damaged", `The copy ${path} does not open as a database: ${saidBy(failure)}`);
  }
  if (seen.notWhole.length > 0) {
    return sayNoCopy("damaged", `The copy ${path} is not whole: ${seen.notWhole.join("\n")}`);
  }
  if (seen.version >= version) {
    return sayNoCopy(
      "notEarlier",
      `The copy ${path} is at version ${seen.version}, which is not earlier than the one of the database, ${version}.`,
    );
  }
  if (!seen.isOfMove) {
    return sayNoCopy(
      "ofEarlierUpdate",
      `The copy ${path} was made by an earlier update, and not by this one.`,
    );
  }
  return { kind: "found", copy: { path, move } };
}
