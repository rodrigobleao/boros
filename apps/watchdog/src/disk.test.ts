import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { cleanSessionTemp, endedSessions, formatBytes, freeBytes } from "./disk";
import { tempDir } from "./test-support";

function stateDb(sessions: Record<string, string>): string {
  const file = join(tempDir("db"), "state.db");
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, state TEXT NOT NULL)");
  const insert = db.prepare("INSERT INTO sessions (id, state) VALUES (?, ?)");
  for (const [id, state] of Object.entries(sessions)) insert.run(id, state);
  db.close();
  return file;
}

describe("cleaning sessions' temporary folders", () => {
  it("deletes only folders of sessions the database records as ended, and says how much they held", async () => {
    const root = tempDir("tmp");
    for (const name of ["done", "running", "stranger"]) {
      mkdirSync(join(root, name));
      writeFileSync(join(root, name, "file.bin"), Buffer.alloc(32 * 1024, 1));
    }
    const db = stateDb({ done: "ended", running: "running" });
    const result = await cleanSessionTemp({ tempRoot: root, ended: () => endedSessions(db) });
    expect(readdirSync(root).sort()).toEqual(["running", "stranger"]);
    expect(result.freed).toEqual([{ path: join(root, "done"), bytes: expect.any(Number) }]);
    expect(result.freed[0]?.bytes).toBeGreaterThanOrEqual(32 * 1024);
    expect(result.problems).toEqual([]);
  });

  it("never follows a link named after an ended session", async () => {
    const root = tempDir("tmp");
    const outside = tempDir("outside");
    writeFileSync(join(outside, "keep.txt"), "x");
    symlinkSync(outside, join(root, "done"));
    const db = stateDb({ done: "ended" });
    const result = await cleanSessionTemp({ tempRoot: root, ended: () => endedSessions(db) });
    expect(readdirSync(outside)).toEqual(["keep.txt"]);
    expect(result.freed).toEqual([]);
  });

  it("deletes nothing and names the database when it cannot read it", async () => {
    const root = tempDir("tmp");
    mkdirSync(join(root, "done"));
    const missing = join(tempDir("db"), "state.db");
    const result = await cleanSessionTemp({ tempRoot: root, ended: () => endedSessions(missing) });
    expect(readdirSync(root)).toEqual(["done"]);
    expect(result.problems).toEqual([expect.stringContaining(`cannot read the sessions in ${missing}`)]);
  });

  it("frees nothing when the temporary folder does not exist", async () => {
    const result = await cleanSessionTemp({
      tempRoot: join(tempDir("tmp"), "absent"),
      ended: async () => new Set(["x"]),
    });
    expect(result).toEqual({ freed: [], problems: [] });
  });
});

describe("free space", () => {
  it("reads the free bytes of an existing folder and nothing for a missing one", () => {
    expect(freeBytes(tempDir("free"))).toBeGreaterThan(0);
    expect(freeBytes(join(tempDir("free"), "missing"))).toBeNull();
  });

  it("formats bytes for people", () => {
    expect(formatBytes(3 * 1024 ** 3)).toBe("3.0 GB");
    expect(formatBytes(320 * 1024 ** 2)).toBe("320 MB");
    expect(formatBytes(64 * 1024)).toBe("64 KB");
  });
});
