import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handClock, RecordedTroubles, testApplication } from "@boros/application/testing";
import { InstantSchema } from "@boros/kernel";
import { SqliteStore } from "@boros/store-sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BACKUPS_FOLDER, DATABASE_FILE } from "../../constants.ts";
import { backup } from "../backup.ts";
import { backupsOf, DailyBackups } from "../daily-backups.ts";

const START_MS = Date.UTC(2026, 11, 23, 9);
const THE_BACKUP = "the backup of the database";

describe("what lies in the folder of backups and is not a folder", () => {
  let dataDir: string;
  let inBackups: (name: string) => string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "boros-backups-not-folders-"));
    inBackups = (name) => join(dataDir, BACKUPS_FOLDER, name);
    new SqliteStore(join(dataDir, DATABASE_FILE)).close();
    mkdirSync(join(dataDir, BACKUPS_FOLDER));
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  it("is no backup and no trouble, and a link to a backup counts as that backup", async () => {
    const kept = join(dataDir, "kept-elsewhere");
    await backup(dataDir, [], kept, InstantSchema.parse(START_MS));
    symlinkSync(kept, inBackups("link-to-a-backup"));
    writeFileSync(inBackups("loose.txt"), "a file\n");
    symlinkSync(inBackups("loose.txt"), inBackups("link-to-a-file"));
    symlinkSync(inBackups("in-a-circle"), inBackups("in-a-circle"));
    symlinkSync(join(dataDir, "nowhere"), inBackups("link-to-nothing"));
    const troubles = new RecordedTroubles();
    const app = testApplication({ clock: handClock(START_MS), troubles });

    await new DailyBackups(app, dataDir, 3).backUp();

    expect(troubles.told).toEqual([{ about: THE_BACKUP, wrong: [] }]);
    expect(backupsOf(dataDir)).toEqual([
      { kind: "backup", folder: inBackups("link-to-a-backup"), madeAtMs: START_MS },
    ]);
    expect(readdirSync(join(dataDir, BACKUPS_FOLDER)).sort()).toEqual([
      "in-a-circle",
      "link-to-a-backup",
      "link-to-a-file",
      "link-to-nothing",
      "loose.txt",
    ]);
  });
});
