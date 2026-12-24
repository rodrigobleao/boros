import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { KeptTroubleSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { MIGRATIONS, SCHEMA_VERSION } from "./schema.ts";
import { SqliteStore } from "./sqlite-store.ts";
import { troublesKeptIn } from "./troubles-read.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-troubles-read-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** The version of the tables before the troubles that are open were kept. */
const BEFORE_THE_TROUBLES = 7;

/** A database file alone in a folder of its own, so that what is written beside it shows. */
const newFile = () => join(mkdtempSync(join(folder, "data-")), "boros.db");

const QUOTA = KeptTroubleSchema.parse({
  about: "the quota of claude",
  words: "Not signed in.",
  firstTold: 2,
  lastTold: 3,
});
const READINGS = KeptTroubleSchema.parse({
  about: "what is asked of the project shop",
  words: "GitHub answered 401.",
  firstTold: 1,
  lastTold: 4,
});

/** A database at a version of its tables, as the boros of that version left it once closed. */
function atVersion(file: string, version: number): void {
  const database = new DatabaseSync(file);
  database.exec(`pragma journal_mode = wal; ${MIGRATIONS.slice(0, version).join("\n")}`);
  database.exec(`pragma user_version = ${version}`);
  database.close();
}

const filesBeside = (file: string) => readdirSync(join(file, ".."));

describe("the troubles of a database, read by whoever does not own it", () => {
  it("are the ones it keeps, told first first, and reading them writes nothing", async () => {
    const file = newFile();
    const store = new SqliteStore(file);
    await store.transaction((tx) => tx.keepTroubles(QUOTA.about, [QUOTA]));
    await store.transaction((tx) => tx.keepTroubles(READINGS.about, [READINGS]));
    store.close();
    const before = filesBeside(file);

    expect(troublesKeptIn(file)).toEqual({ kind: "kept", troubles: [READINGS, QUOTA] });
    expect(filesBeside(file)).toEqual(before);
  });

  it("are read through the last writes of a store that is open, which goes on as it was", async () => {
    const file = newFile();
    const store = new SqliteStore(file);
    try {
      await store.transaction((tx) => tx.keepTroubles(QUOTA.about, [QUOTA]));
      expect(troublesKeptIn(file)).toEqual({ kind: "kept", troubles: [QUOTA] });
      await store.transaction((tx) => tx.keepTroubles(QUOTA.about, []));
      expect(troublesKeptIn(file)).toEqual({ kind: "kept", troubles: [] });
    } finally {
      store.close();
    }
    // Nothing of the reading stays open: the store, closed last, took its last writes back into the file.
    expect(filesBeside(file)).toEqual(["boros.db"]);
  });

  it("are none in the database of an older boros, which is left at its version and copied nowhere", () => {
    const file = newFile();
    atVersion(file, BEFORE_THE_TROUBLES);
    expect(troublesKeptIn(file)).toEqual({ kind: "older" });
    expect(filesBeside(file)).toEqual(["boros.db"]);
    const database = new DatabaseSync(file, { readOnly: true });
    expect(database.prepare("pragma user_version").get()).toEqual({ user_version: BEFORE_THE_TROUBLES });
    database.close();
  });

  it("are not read from the database of a newer boros, which says its version", () => {
    const file = newFile();
    atVersion(file, SCHEMA_VERSION);
    const database = new DatabaseSync(file);
    database.exec(`pragma user_version = ${SCHEMA_VERSION + 1}`);
    database.close();
    expect(troublesKeptIn(file)).toEqual({ kind: "newer", version: SCHEMA_VERSION + 1 });
    expect(troublesKeptIn(file)).toEqual({ kind: "newer", version: SCHEMA_VERSION + 1 });
  });

  it("are read from the first version that keeps them", () => {
    const file = newFile();
    atVersion(file, BEFORE_THE_TROUBLES + 1);
    expect(troublesKeptIn(file)).toEqual({ kind: "kept", troubles: [] });
  });
});
