import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { describeWhatWouldBeLost, findCopyOfUpdate, putCopyInPlace } from "../index.ts";
import { SqliteStore } from "../sqlite-store.ts";
import {
  copyOf,
  EARLIER_MOVE,
  inDatabase,
  KEPT,
  MOVE,
  namesBeside,
  REFUSAL,
  readWhole,
  writeStoreOfFailedVersion,
} from "../testing/store-of-update.ts";

const root = mkdtempSync(join(tmpdir(), "boros-spoiled-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const PAGE_BYTES = 4096;
const NO_DATABASE = "no database at all ".repeat(PAGE_BYTES);
const NOT_OPENED = [
  ["is no database", "file is not a database", (file: string) => writeFileSync(file, NO_DATABASE)],
  ["is not there", "unable to open database file", (file: string) => rmSync(file)],
] as const;

async function failedVersion(): Promise<string> {
  const file = join(mkdtempSync(join(root, "data-")), "boros.db");
  await writeStoreOfFailedVersion(file);
  return file;
}

function spoilTableOfRecords(file: string): void {
  const page = inDatabase(file, (database) =>
    Number(
      database.prepare("select rootpage from sqlite_schema where name = 'installation_records'").get()?.[
        "rootpage"
      ],
    ),
  );
  const opened = openSync(file, "r+");
  writeSync(opened, Buffer.alloc(PAGE_BYTES, 7), 0, PAGE_BYTES, (page - 1) * PAGE_BYTES);
  closeSync(opened);
}

describe("a database that the failed version spoiled", () => {
  it.each(NOT_OPENED)("%s: each question is answered, and nothing moves", async (_what, said, spoil) => {
    const file = await failedVersion();
    spoil(file);
    const [names, copyBefore] = [namesBeside(file), readFileSync(copyOf(file), "base64")];
    const why = `Which copy belongs to the database ${file} is not known, since it does not open as one: ${said}`;
    expect(findCopyOfUpdate(file, MOVE)).toEqual({ kind: "none", reason: "databaseUnreadable", why });
    expect(putCopyInPlace(file, REFUSAL)).toEqual({ kind: "nothingMoved", why });
    expect(describeWhatWouldBeLost(file, { path: copyOf(file), move: MOVE })).toEqual([
      `whatever ${file} holds and ${copyOf(file)} does not, since the two cannot be compared: ${said}`,
    ]);
    expect(namesBeside(file)).toEqual(names);
    expect(readFileSync(copyOf(file), "base64")).toBe(copyBefore);
  });

  it("gives way to the copy when only a table of it cannot be read, and that table is named", async () => {
    const file = await failedVersion();
    spoilTableOfRecords(file);
    const sought = findCopyOfUpdate(file, MOVE);
    expect(sought).toEqual({ kind: "found", copy: { path: copyOf(file), move: MOVE } });
    expect(describeWhatWouldBeLost(file, { path: copyOf(file), move: MOVE })).toContain(
      'whatever the table "installation_records" holds, which this boros cannot read: database disk image is malformed',
    );
    expect(putCopyInPlace(file, REFUSAL)).toEqual({ kind: "inPlace" });
    expect(await readWhole(new SqliteStore(file))).toEqual({
      streams: [KEPT],
      events: [1],
      records: [EARLIER_MOVE, MOVE, REFUSAL],
    });
  });
});

describe("a copy that was spoiled after it was found", () => {
  it("cannot be compared with the database, which is said and not thrown", async () => {
    const file = await failedVersion();
    writeFileSync(copyOf(file), NO_DATABASE);
    expect(describeWhatWouldBeLost(file, { path: copyOf(file), move: MOVE })).toEqual([
      `whatever ${file} holds and ${copyOf(file)} does not, since the two cannot be compared: file is not a database`,
    ]);
  });
});
