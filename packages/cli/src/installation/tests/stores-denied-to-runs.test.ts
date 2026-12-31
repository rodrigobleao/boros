import { join } from "node:path";
import { listFilesOfEveryStore } from "@boros/store-sqlite";
import { describe, expect, it } from "vitest";
import { DATABASE_FILE } from "../../constants.ts";
import { deniedOnThisMachine } from "../settings.ts";

describe("what no run may read of the stores of boros", () => {
  const denied = deniedOnThisMachine("/home/ana", "/data/boros");

  it("is the database, the store given up and each copy, with the files of their last writes", () => {
    const stores = [
      "boros.db",
      "boros.db.given-up",
      "boros.db.before-version.partial",
      "boros.db.before-version-2",
    ];
    const files = stores.flatMap((store) => [store, `${store}-wal`, `${store}-shm`, `${store}-journal`]);
    expect(denied).toEqual(expect.arrayContaining(files.map((file) => join("/data/boros", file))));
  });

  it("is every file that the store may keep", () => {
    const files = listFilesOfEveryStore(join("/data/boros", DATABASE_FILE));
    expect(denied).toEqual(expect.arrayContaining(files));
  });
});
