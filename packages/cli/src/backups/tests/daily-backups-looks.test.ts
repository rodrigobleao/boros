import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKUP_LOOK_EVERY_MS } from "@boros/application";
import { handClock, RecordedTroubles, TEST_POLICY, testApplication } from "@boros/application/testing";
import { PolicySchema } from "@boros/kernel";
import { SqliteStore } from "@boros/store-sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKUPS_FOLDER, DATABASE_FILE } from "../../constants.ts";
import { DailyBackups } from "../daily-backups.ts";

const THE_LOOKS = "the looks for a backup of the database that is due";

describe("the looks for a daily backup that is due", () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "boros-backup-looks-"));
    new SqliteStore(join(dataDir, DATABASE_FILE)).close();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("are an hour apart when boros serves", () => {
    expect(BACKUP_LOOK_EVERY_MS).toBe(3_600_000);
  });

  it("are not further apart than the shortest interval that the policy allows", () => {
    const isAllowed = (everyHours: number) =>
      PolicySchema.safeParse({ ...TEST_POLICY, backup: { everyHours } }).success;
    const looksApartHours = BACKUP_LOOK_EVERY_MS / 3_600_000;
    expect(isAllowed(looksApartHours)).toBe(true);
    expect(isAllowed(looksApartHours - 1)).toBe(false);
  });

  it("start at once, tell a look that failed outright, come again when the pace has passed, and stop", async () => {
    const troubles = new RecordedTroubles();
    const backups = new DailyBackups(
      testApplication({ clock: handClock(Date.UTC(2026, 11, 23, 9)), troubles }),
      dataDir,
      3,
    );
    writeFileSync(join(dataDir, BACKUPS_FOLDER), "a file where the folder of backups should be\n");
    const looks = () => troubles.told.filter(({ about }) => about === THE_LOOKS);

    const pace = backups.every(1_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(looks()).toEqual([{ about: THE_LOOKS, wrong: [expect.stringContaining("ENOTDIR")] }]);
    await vi.advanceTimersByTimeAsync(999);
    expect(looks()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(looks()).toHaveLength(2);

    await pace.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(looks()).toHaveLength(2);
  });
});
