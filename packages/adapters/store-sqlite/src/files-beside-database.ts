import { closeSync, fsyncSync, openSync, rmSync } from "node:fs";
import { SCHEMA_VERSION } from "./schema.ts";

export const COPY_SUFFIX = ".before-version-";
export const UNFINISHED_COPY_SUFFIX = ".before-version.partial";
const GIVEN_UP_SUFFIX = ".given-up";
export const JOURNAL_SUFFIX = "-journal";
const SIDE_FILE_SUFFIXES = ["-wal", "-shm", JOURNAL_SUFFIX];

export function pathOfCopyBeforeVersion(database: string, version: number): string {
  return `${database}${COPY_SUFFIX}${version}`;
}

export function pathOfGivenUpStore(database: string): string {
  return `${database}${GIVEN_UP_SUFFIX}`;
}

export function listFilesOfEveryStore(database: string): string[] {
  const versions = Array.from({ length: SCHEMA_VERSION }, (_, place) => place + 1);
  const stores = [
    database,
    pathOfGivenUpStore(database),
    `${database}${UNFINISHED_COPY_SUFFIX}`,
    ...versions.map((version) => pathOfCopyBeforeVersion(database, version)),
  ];
  return stores.flatMap((store) => [store, ...SIDE_FILE_SUFFIXES.map((suffix) => `${store}${suffix}`)]);
}

export function removeSideFilesOf(database: string): void {
  for (const suffix of SIDE_FILE_SUFFIXES) rmSync(`${database}${suffix}`, { force: true });
}

export function forceToDisk(path: string): void {
  const opened = openSync(path, "r");
  try {
    fsyncSync(opened);
  } finally {
    closeSync(opened);
  }
}
