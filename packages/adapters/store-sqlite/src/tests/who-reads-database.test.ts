import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { SqliteStore } from "../sqlite-store.ts";
import { openStoreOfNewerBoros, rewriteStoreAsOlderBorosLeft } from "../testing/index.ts";
import { findWhoReadsDatabase } from "../who-reads-database.ts";

let folder: string;
let file: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "boros-who-reads-"));
  file = join(folder, "boros.db");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

it("a database at the version of this boros, at an earlier one or not there yet is read by this boros", () => {
  expect(findWhoReadsDatabase(file)).toEqual({ kind: "thisBoros" });
  expect(readdirSync(folder)).toEqual([]);
  new SqliteStore(file).close();
  expect(findWhoReadsDatabase(file)).toEqual({ kind: "thisBoros" });
  rewriteStoreAsOlderBorosLeft(file, 1);
  expect(findWhoReadsDatabase(file)).toEqual({ kind: "thisBoros" });
});

it("a database whose tables a newer boros changed is read by that one alone, also while it has it open", () => {
  const store = openStoreOfNewerBoros(file, ["create table shelves (name text not null) strict;"]);
  expect(findWhoReadsDatabase(file)).toEqual({ kind: "newerBorosAlone" });
  store.close();
  expect(findWhoReadsDatabase(file)).toEqual({ kind: "newerBorosAlone" });
});

it("who reads a file that does not open as a database is not known, with what was said of it", () => {
  writeFileSync(file, "no database at all, and long enough to be read as the head of one");

  expect(findWhoReadsDatabase(file)).toEqual({ kind: "notKnown", why: "file is not a database" });
});
