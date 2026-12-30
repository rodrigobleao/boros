import { readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { saidBy } from "@boros/application";
import { z } from "zod";
import {
  COPY_SUFFIX,
  forceToDisk,
  JOURNAL_SUFFIX,
  pathOfCopyBeforeVersion,
  UNFINISHED_COPY_SUFFIX,
} from "./files-beside-database.ts";

const VERSION_WITH_SIDE_FILE = /^\d+(-journal|-wal|-shm)?$/;

const VersionRowSchema = z.object({ user_version: z.number() });

export function readVersionIn(database: DatabaseSync): number {
  return VersionRowSchema.parse(database.prepare("pragma user_version").get()).user_version;
}

function readVersionOfTables(database: DatabaseSync, newestVersion: number): number {
  const version = readVersionIn(database);
  if (version > newestVersion) {
    throw new Error(`This database is at version ${version}, newer than this program (${newestVersion}).`);
  }
  return version;
}

function removeCopiesOfEarlierUpdates(path: string): void {
  const start = `${basename(path)}${COPY_SUFFIX}`;
  const folder = dirname(path);
  for (const name of readdirSync(folder)) {
    // why: a journal left beside an earlier copy would be taken for the one of the next copy of that name, and damage it; held by "leaves nothing of an earlier copy beside the new one"
    if (name.startsWith(start) && VERSION_WITH_SIDE_FILE.test(name.slice(start.length))) {
      rmSync(join(folder, name));
    }
  }
}

function removeUnfinishedCopy(path: string): void {
  const unfinished = `${path}${UNFINISHED_COPY_SUFFIX}`;
  rmSync(unfinished, { force: true });
  rmSync(`${unfinished}${JOURNAL_SUFFIX}`, { force: true });
}

function writeDatabaseTo(path: string, copy: string): void {
  // why: SQLite copies no database from inside a transaction, and the one that changes the tables is open; held by "copies what another process wrote just before the tables were held, and lets none write between the copy and the change"
  const reader = new DatabaseSync(path);
  try {
    reader.prepare("vacuum into ?").run(copy);
  } finally {
    reader.close();
  }
}

function copyBeforeTablesChange(path: string, versionReached: number): void {
  const copy = pathOfCopyBeforeVersion(path, versionReached);
  const unfinished = `${path}${UNFINISHED_COPY_SUFFIX}`;
  try {
    removeUnfinishedCopy(path);
    removeCopiesOfEarlierUpdates(path);
    writeDatabaseTo(path, unfinished);
    forceToDisk(unfinished);
    renameSync(unfinished, copy);
    forceToDisk(dirname(path));
  } catch (cause) {
    removeUnfinishedCopy(path);
    throw new Error(
      `The tables of the database were not changed, since the copy that is kept of it first, ${copy}, could not be made: ${saidBy(cause)}`,
      { cause },
    );
  }
}

function applyLackedChanges(database: DatabaseSync, path: string, changes: readonly string[]): void {
  const version = readVersionOfTables(database, changes.length);
  if (version === changes.length) return;
  if (version > 0) copyBeforeTablesChange(path, changes.length);
  for (const change of changes.slice(version)) database.exec(change);
  database.exec(`pragma user_version = ${changes.length}`);
}

export function bringTablesUpToDate(database: DatabaseSync, path: string, changes: readonly string[]): void {
  if (readVersionOfTables(database, changes.length) === changes.length) return;
  database.exec("begin immediate");
  try {
    applyLackedChanges(database, path, changes);
    database.exec("commit");
  } catch (failure) {
    database.exec("rollback");
    throw failure;
  }
}
