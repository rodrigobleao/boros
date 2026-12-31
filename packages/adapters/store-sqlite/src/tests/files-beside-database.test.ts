import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { listFilesOfEveryStore, putCopyInPlace } from "../index.ts";
import { MIGRATIONS, SCHEMA_VERSION } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";
import { openStoreOfNewerBoros } from "../testing/index.ts";
import {
  copyOf,
  givenUpOf,
  namesBeside,
  REFUSAL,
  TWO_CHANGES,
  writeStoreOfEarlierVersion,
  writeStoreOfFailedVersion,
} from "../testing/store-of-update.ts";

const root = mkdtempSync(join(tmpdir(), "boros-beside-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const newFile = () => join(mkdtempSync(join(root, "data-")), "boros.db");

describe("the files that are kept beside the database", () => {
  it("are listed with the database, each store with the files that hold its last writes", () => {
    const paths = listFilesOfEveryStore("/data/boros.db");
    const copies = Array.from({ length: SCHEMA_VERSION }, (_, place) => copyOf("/data/boros.db", place + 1));
    const stores = [
      "/data/boros.db",
      "/data/boros.db.given-up",
      "/data/boros.db.before-version.partial",
      ...copies,
    ];
    expect(paths).toEqual(
      stores.flatMap((store) => [store, `${store}-wal`, `${store}-shm`, `${store}-journal`]),
    );
  });

  it("are the ones that an update and a way back really leave", async () => {
    const updated = newFile();
    const older = new DatabaseSync(updated);
    older.exec(MIGRATIONS.slice(0, -1).join("\n"));
    older.exec(`pragma user_version = ${SCHEMA_VERSION - 1}`);
    older.close();
    new SqliteStore(updated).close();
    expect(namesBeside(updated)).toEqual(["boros.db", basename(copyOf(updated, SCHEMA_VERSION))]);
    expect(listFilesOfEveryStore(updated)).toContain(copyOf(updated, SCHEMA_VERSION));

    const failed = newFile();
    await writeStoreOfFailedVersion(failed);
    putCopyInPlace(failed, REFUSAL);
    expect(namesBeside(failed)).toEqual(["boros.db", basename(givenUpOf(failed))]);
    expect(listFilesOfEveryStore(failed)).toContain(givenUpOf(failed));
  });
});

describe("the copy that is made before the tables change", () => {
  it("leaves nothing of an earlier copy beside the new one", async () => {
    const file = newFile();
    await writeStoreOfEarlierVersion(file);
    for (const suffix of ["", "-journal", "-wal", "-shm", "-journal.kept", "-other"]) {
      writeFileSync(`${copyOf(file)}${suffix}`, "of an earlier update");
    }
    writeFileSync(`${copyOf(file, 3)}-journal`, "of an earlier update");
    openStoreOfNewerBoros(file, TWO_CHANGES).close();
    const copy = basename(copyOf(file));
    expect(namesBeside(file)).toEqual(["boros.db", copy, `${copy}-journal.kept`, `${copy}-other`]);
  });
});
