import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InstantSchema, MS_PER_DAY } from "@boros/kernel";
import { SqliteStore } from "@boros/store-sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backup } from "../../backups/backup.ts";
import { BACKUPS_FOLDER, DATABASE_FILE } from "../../constants.ts";
import { BackupsCheckup } from "../doctor-backups.ts";

const NONE =
  "There is no backup of the database here yet: `boros serve` takes one each time the hours of the policy's backup.everyHours have passed, unless its backup.keepCount is 0.";

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-doctor-backups-"));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

const backups = () => join(dataDir, BACKUPS_FOLDER);
/** The time of the clock that the look is given: a day after the backups of these tests. */
const NOW_MS = Date.UTC(2026, 11, 24, 9);
const look = (nowMs = NOW_MS) => new BackupsCheckup(dataDir, () => nowMs).examine();

/** Takes a backup of the database of the data folder into a folder of backups, as made at an instant. */
async function takenAt(name: string, madeAtMs: number): Promise<string> {
  const to = join(backups(), name);
  await backup(dataDir, [], to, InstantSchema.parse(madeAtMs));
  return to;
}

describe("a look at the backups of the database", () => {
  it("names itself", () => {
    expect(new BackupsCheckup(dataDir).about).toBe("backups");
  });

  it("says that there is none when there is no folder of backups, and makes none", async () => {
    expect(await look()).toEqual([{ name: "backups", where: backups(), status: "absent", seen: NONE }]);
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it("says that there is none in a folder of backups that holds no backup it can read", async () => {
    mkdirSync(join(backups(), "half written"), { recursive: true });
    writeFileSync(join(backups(), "half written", "backup.json"), "{");
    writeFileSync(join(backups(), "notes.txt"), "Not a backup.\n");
    expect(await look()).toEqual([{ name: "backups", where: backups(), status: "absent", seen: NONE }]);
  });

  it("says when the one backup there was taken", async () => {
    new SqliteStore(join(dataDir, DATABASE_FILE)).close();
    await takenAt("only", Date.UTC(2026, 11, 23, 9));
    expect(await look()).toEqual([
      {
        name: "backups",
        where: backups(),
        status: "ok",
        seen: "The newest backup of the database was taken at 2026-12-23T09:00:00.000Z; the folder keeps 1 backup.",
      },
    ]);
  });

  it("finds the newest by what the lists say, whatever the folders are called, and counts only the backups", async () => {
    new SqliteStore(join(dataDir, DATABASE_FILE)).close();
    await takenAt("a", Date.UTC(2026, 11, 21, 9));
    await takenAt("b", Date.UTC(2026, 11, 23, 9));
    const oldest = await takenAt("c", Date.UTC(2026, 11, 20, 9));
    mkdirSync(join(backups(), "not one"));
    const before = readdirSync(oldest).map((file) => readFileSync(join(oldest, file)));

    const [found] = await look();

    expect(found?.seen).toBe(
      "The newest backup of the database was taken at 2026-12-23T09:00:00.000Z; the folder keeps 3 backups.",
    );
    // Nothing of a backup was opened: no file was left beside its database, and none was changed.
    expect(readdirSync(oldest).sort()).toEqual(["backup.json", DATABASE_FILE]);
    expect(readdirSync(oldest).map((file) => readFileSync(join(oldest, file)))).toEqual(before);
  });

  it("does not take a backup that says it was taken later than now for the newest, and says how many do", async () => {
    new SqliteStore(join(dataDir, DATABASE_FILE)).close();
    await takenAt("ahead", NOW_MS + 30 * MS_PER_DAY);
    await takenAt("further", NOW_MS + 31 * MS_PER_DAY);
    await takenAt("past", Date.UTC(2026, 11, 23, 9));

    expect((await look())[0]?.seen).toBe(
      "The newest backup of the database was taken at 2026-12-23T09:00:00.000Z; the folder keeps 3 backups. Of those, 2 backups say they were taken later than now, by a clock that was ahead.",
    );
    expect((await look(NOW_MS + 30 * MS_PER_DAY))[0]?.seen).toBe(
      "The newest backup of the database was taken at 2027-01-23T09:00:00.000Z; the folder keeps 3 backups. Of those, 1 backup says it was taken later than now, by a clock that was ahead.",
    );
  });

  it("says when every backup there says it was taken later than now, and that a new one comes at once", async () => {
    new SqliteStore(join(dataDir, DATABASE_FILE)).close();
    await takenAt("ahead", NOW_MS + 1);
    expect(await look()).toEqual([
      {
        name: "backups",
        where: backups(),
        status: "ok",
        seen: "Every backup here says it was taken later than now, by a clock that was ahead, and the folder keeps 1 backup: `boros serve` takes a new one at its next look.",
      },
    ]);
    expect((await look(NOW_MS + 1))[0]?.seen).toMatch(/^The newest backup of the database was taken at /);
  });
});
