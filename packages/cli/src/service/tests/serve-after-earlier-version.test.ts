import { mkdtempSync, rmSync } from "node:fs";
import { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { summaryOver } from "@boros/application";
import { handClock, TEST_PROJECT, testApplication } from "@boros/application/testing";
import { CommitIdSchema } from "@boros/kernel";
import { SqliteStore } from "@boros/store-sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DATABASE_FILE } from "../../constants.ts";
import { summaryLines } from "../../reports/summary.ts";
import { serve } from "../serve.ts";

vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  ownStart: () => "Tue Dec 29 05:42:53 2026",
}));

const NO_DOOR = "This test opens no door.";
const COMMIT = CommitIdSchema.parse("b".repeat(40));
const EARLIER_START_MS = Date.UTC(2026, 11, 29, 7);
const START_MS = Date.UTC(2026, 11, 29, 8);
const EARLIER_START_AS_WRITTEN = `{"kind":"started","version":"0.5.0-alpha.0","commit":"${"a".repeat(40)}","at":${EARLIER_START_MS}}`;

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-earlier-version-"));
  vi.spyOn(Server.prototype, "listen").mockImplementation(() => {
    throw new Error(NO_DOOR);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dataDir, { recursive: true, force: true });
});

function writeEarlierStartPastTheStore(file: string): void {
  new SqliteStore(file).close();
  const db = new DatabaseSync(file);
  db.prepare("insert into installation_records (kind, name, body) values (?, ?, ?)").run(
    "started",
    null,
    EARLIER_START_AS_WRITTEN,
  );
  db.close();
}

it("a boros that serves over the store of version 0.5.0-alpha.0 reads its start, and records its own after it", async () => {
  const file = join(dataDir, DATABASE_FILE);
  writeEarlierStartPastTheStore(file);
  const store = new SqliteStore(file);
  try {
    const app = testApplication({
      store,
      clock: handClock(START_MS),
      startConditions: { borosCommit: COMMIT },
    });
    await expect(serve(app, dataDir, { tokens: [] }, "127.0.0.1:0")).rejects.toThrow(NO_DOOR);

    expect(await store.transaction((tx) => tx.installationRecords())).toEqual([
      { kind: "started", version: "0.5.0-alpha.0", commit: "a".repeat(40), at: EARLIER_START_MS },
      { kind: "started", version: "0.6.0-alpha.1", commit: COMMIT, at: START_MS },
    ]);
    const lines = summaryLines(await summaryOver(app, TEST_PROJECT, 1));
    const running = lines.findIndex((line) => line.startsWith("boros that runs: "));
    expect(lines.slice(running, running + 4)).toEqual([
      "boros that runs: 0.6.0-alpha.1, commit bbbbbbbbbb, since 2026-12-29T08:00:00.000Z",
      "starts of boros:",
      "  2026-12-29T07:00:00.000Z  0.5.0-alpha.0, commit aaaaaaaaaa",
      "  2026-12-29T08:00:00.000Z  0.6.0-alpha.1, commit bbbbbbbbbb",
    ]);
  } finally {
    store.close();
  }
});
