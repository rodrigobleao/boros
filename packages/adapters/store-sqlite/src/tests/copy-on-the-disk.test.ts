import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, expect, it, vi } from "vitest";
import { SCHEMA_VERSION } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";
import { openStoreOfNewerBoros } from "../testing/index.ts";

const { asked, opened } = vi.hoisted(() => {
  const asked: string[] = [];
  const opened = new Map<number, string>();
  return { asked, opened };
});

vi.mock("node:fs", async (importOriginal) => {
  const disk = await importOriginal<typeof import("node:fs")>();
  return {
    ...disk,
    openSync: (path: string, flags: string) => {
      const file = disk.openSync(path, flags);
      opened.set(file, basename(path));
      asked.push(`open ${basename(path)} with ${flags}`);
      return file;
    },
    fsyncSync: (file: number) => {
      disk.fsyncSync(file);
      asked.push(`force ${opened.get(file)}`);
    },
    closeSync: (file: number) => {
      disk.closeSync(file);
      asked.push(`close ${opened.get(file)}`);
    },
    renameSync: (from: string, to: string) => {
      disk.renameSync(from, to);
      asked.push(`rename ${basename(from)} to ${basename(to)}`);
    },
  };
});

const root = mkdtempSync(join(tmpdir(), "boros-copy-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

it("forces the copy to the disk before it has its name, and its name before the tables change", () => {
  const file = join(root, "boros.db");
  const change = "create table shelves (name text not null) strict;";
  new SqliteStore(file).close();
  const execute = DatabaseSync.prototype.exec;
  vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, statement) {
    if (statement === change) asked.push("change the tables");
    execute.call(this, statement);
  });

  openStoreOfNewerBoros(file, [change]).close();
  expect(asked).toEqual([
    "open boros.db.before-version.partial with r",
    "force boros.db.before-version.partial",
    "close boros.db.before-version.partial",
    `rename boros.db.before-version.partial to boros.db.before-version-${SCHEMA_VERSION + 1}`,
    `open ${basename(root)} with r`,
    `force ${basename(root)}`,
    `close ${basename(root)}`,
    "change the tables",
  ]);
});
