import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { subjectThatEnded, subjectThatMayWorkAgain } from "@boros/application";
import { InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readOpenTroublesWithoutWriting } from "../read-open-troubles.ts";
import { MIGRATIONS, THE_OPEN_TROUBLES } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";

const DISK = subjectThatMayWorkAgain("the disk");
const NOTICE = subjectThatEnded("the effect effect-1");
const SHORT = { words: "The disk is short.", since: InstantSchema.parse(5) };
const LOST = { words: "The notice was lost.", since: InstantSchema.parse(3) };

let folder: string;
let path: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "boros-read-troubles-"));
  path = join(folder, "boros.db");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

async function storeWithTwoTroubles(): Promise<SqliteStore> {
  const store = new SqliteStore(path);
  await store.transaction(async (tx) => {
    await tx.replaceOpenTroubles(DISK, [SHORT]);
    await tx.replaceOpenTroubles(NOTICE, [LOST]);
  });
  return store;
}

const BOTH = [
  { ...NOTICE, ...LOST },
  { ...DISK, ...SHORT },
];

describe("the open troubles, read by a command that is no boros at work", () => {
  it("are none where there is no database, and none is made", () => {
    expect(readOpenTroublesWithoutWriting(path)).toEqual([]);
    expect(readdirSync(folder)).toEqual([]);
  });

  it("are given the oldest first from a database that nobody has open, which stays as it was", async () => {
    (await storeWithTwoTroubles()).close();
    const before = readFileSync(path);
    expect(readOpenTroublesWithoutWriting(path)).toEqual(BOTH);
    expect(readdirSync(folder)).toEqual(["boros.db"]);
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it("are read through the last writes of the boros that works, and the database is let go", async () => {
    const working = await storeWithTwoTroubles();
    expect(readOpenTroublesWithoutWriting(path)).toEqual(BOTH);
    await working.transaction((tx) => tx.replaceOpenTroubles(DISK, []));
    expect(readOpenTroublesWithoutWriting(path)).toEqual([{ ...NOTICE, ...LOST }]);
    working.close();
    expect(readdirSync(folder)).toEqual(["boros.db"]);
  });

  it("are none in a database written before they were kept, which is not brought up to date", () => {
    const versionBefore = MIGRATIONS.indexOf(THE_OPEN_TROUBLES);
    const old = new DatabaseSync(path);
    old.exec(`${MIGRATIONS.slice(0, versionBefore).join("\n")} pragma user_version = ${versionBefore};`);
    old.close();
    expect(readOpenTroublesWithoutWriting(path)).toEqual([]);
    const after = new DatabaseSync(path);
    expect(after.prepare("pragma user_version").get()).toEqual({ user_version: versionBefore });
    after.close();
    expect(readdirSync(folder)).toEqual(["boros.db"]);
  });
});
