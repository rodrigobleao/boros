import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handClock, RecordedTroubles, TEST_POLICY, testApplication } from "@boros/application/testing";
import { PolicySchema } from "@boros/kernel";
import { SqliteStore } from "@boros/store-sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DATABASE_FILE } from "../../constants.ts";
import { backupsOf, DailyBackups } from "../daily-backups.ts";

const START_MS = Date.UTC(2026, 11, 23, 9);
const MS_PER_HOUR = 3_600_000;

describe.each([
  { named: "the default interval", written: {}, intervalMs: 24 * MS_PER_HOUR },
  { named: "an interval of six hours", written: { everyHours: 6 }, intervalMs: 6 * MS_PER_HOUR },
  { named: "an interval of two days", written: { everyHours: 48 }, intervalMs: 48 * MS_PER_HOUR },
])("a backup of the database under $named", ({ written, intervalMs }) => {
  let dataDir: string;
  let database: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "boros-backup-interval-"));
    database = join(dataDir, DATABASE_FILE);
    new SqliteStore(database).close();
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  function backingUp() {
    const clock = handClock(START_MS);
    const troubles = new RecordedTroubles();
    const policy = PolicySchema.parse({ ...TEST_POLICY, backup: written });
    const backups = new DailyBackups(testApplication({ clock, troubles, policy }), dataDir, 3);
    const lastWrong = () => troubles.told.at(-1)?.wrong;
    return { clock, backups, lastWrong };
  }
  const takenAfterMs = () => backupsOf(dataDir).map(({ madeAtMs }) => madeAtMs - START_MS);

  it("is not due just before the interval has passed, and is due once it has", async () => {
    const { clock, backups } = backingUp();
    await backups.backUp();
    clock.advance(intervalMs - 1);
    await backups.backUp();
    expect(takenAfterMs()).toEqual([0]);

    clock.advance(1);
    await backups.backUp();
    expect(takenAfterMs()).toEqual([0, intervalMs]);
  });

  it("that failed is tried again once the interval has passed, and not before", async () => {
    const { clock, backups, lastWrong } = backingUp();
    writeFileSync(database, "this is not a database");
    await backups.backUp();
    rmSync(database);
    new SqliteStore(database).close();
    clock.advance(intervalMs - 1);
    await backups.backUp();
    expect(takenAfterMs()).toEqual([]);
    expect(lastWrong()).toEqual([expect.stringMatching(/^No backup of the database was taken\. ./)]);

    clock.advance(1);
    await backups.backUp();
    expect(takenAfterMs()).toEqual([intervalMs]);
    expect(lastWrong()).toEqual([]);
  });
});
