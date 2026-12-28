import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handClock, RecordedTroubles, testApplication } from "@boros/application/testing";
import { InstantSchema, MS_PER_DAY } from "@boros/kernel";
import { SqliteStore } from "@boros/store-sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BACKUPS_FOLDER, DATABASE_FILE } from "../../constants.ts";
import { backup, MANIFEST_FILE, ManifestSchema } from "../backup.ts";
import { backupsOf, DailyBackups } from "../daily-backups.ts";

/** The time of the first round, and the name of the folder of a backup taken then. */
const START_MS = Date.UTC(2026, 11, 23, 9);
const FIRST = "2026-12-23T090000.000Z";

/** What the troubles of the backups are about, as they are told. */
const THE_BACKUP = "the backup of the database";

const DATABASE_NOT_BACKED_UP: unknown = expect.stringMatching(/^No backup of the database was taken\. ./);

const mayBeRefused = process.getuid?.() !== 0;

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-daily-backups-"));
  new SqliteStore(join(dataDir, DATABASE_FILE)).close();
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

function backingUp(keepCount = 3) {
  const clock = handClock(START_MS);
  const troubles = new RecordedTroubles();
  const backups = new DailyBackups(testApplication({ clock, troubles }), dataDir, keepCount);
  const told = () => troubles.told.filter(({ about }) => about === THE_BACKUP);
  return { clock, backups, told };
}

const backupsFolder = () => join(dataDir, BACKUPS_FOLDER);
const folders = () => readdirSync(backupsFolder()).sort();
const manifestOf = (name: string): unknown =>
  JSON.parse(readFileSync(join(backupsFolder(), name, "backup.json"), "utf8"));

const listOf = (name: string) => join(backupsFolder(), name, MANIFEST_FILE);
const unreadableList = (name: string, code: string): unknown =>
  expect.stringContaining(
    `The list of the backup in ${join(backupsFolder(), name)} cannot be read, so that backup is neither counted nor deleted. ${code}`,
  );

/** Puts a database where there was a file that is not one, so that a backup fails until it is put back. */
function breakTheDatabase(): void {
  writeFileSync(join(dataDir, DATABASE_FILE), "this is not a database");
}

function mendTheDatabase(): void {
  rmSync(join(dataDir, DATABASE_FILE));
  new SqliteStore(join(dataDir, DATABASE_FILE)).close();
}

describe("the daily backup of the database", () => {
  it("is taken when there is none, of the database alone, at the time of the clock", async () => {
    const { backups, told } = backingUp();
    await backups.backUp();

    expect(folders()).toEqual([FIRST]);
    expect(existsSync(join(backupsFolder(), FIRST, DATABASE_FILE))).toBe(true);
    expect(manifestOf(FIRST)).toMatchObject({ madeAt: "2026-12-23T09:00:00.000Z", repositories: [] });
    expect(backupsOf(dataDir).map(({ madeAtMs }) => madeAtMs)).toEqual([START_MS]);
    expect(told()).toEqual([{ about: THE_BACKUP, wrong: [] }]);
  });

  it("is not taken again the same day, and is taken again once a day has passed", async () => {
    const { clock, backups } = backingUp();
    await backups.backUp();
    clock.advance(MS_PER_DAY - 1);
    await backups.backUp();
    expect(folders()).toEqual([FIRST]);

    clock.advance(1);
    await backups.backUp();
    expect(folders()).toEqual([FIRST, "2026-12-24T090000.000Z"]);

    // The newest backup says whether one is due, not the oldest.
    clock.advance(MS_PER_DAY - 1);
    await backups.backUp();
    expect(folders()).toEqual([FIRST, "2026-12-24T090000.000Z"]);
  });

  it("is not taken twice at the same instant, nor tried again at the instant it failed", async () => {
    const { backups, told } = backingUp();
    await backups.backUp();
    await backups.backUp();
    expect(folders()).toEqual([FIRST]);
    expect(told()).toEqual([
      { about: THE_BACKUP, wrong: [] },
      { about: THE_BACKUP, wrong: [] },
    ]);

    rmSync(backupsFolder(), { recursive: true });
    breakTheDatabase();
    await backups.backUp();
    mendTheDatabase();
    await backups.backUp();
    expect(existsSync(backupsFolder()) ? folders() : []).toEqual([]);
    expect(told()).toHaveLength(4);
    expect(told().at(-1)).toEqual({ about: THE_BACKUP, wrong: [DATABASE_NOT_BACKED_UP] });
  });

  it("is not taken where there is no database, and tells nothing", async () => {
    const { backups, told } = backingUp();
    rmSync(join(dataDir, DATABASE_FILE));
    await backups.backUp();

    expect(existsSync(backupsFolder())).toBe(false);
    expect(told()).toEqual([]);
  });

  it("keeps the newest ones, and never deletes a folder that is not a backup", async () => {
    const { clock, backups, told } = backingUp(2);
    const foreign = ["notes", "half", "undated"];
    for (const name of foreign) mkdirSync(join(backupsFolder(), name), { recursive: true });
    writeFileSync(join(backupsFolder(), "notes", "mine.txt"), "kept\n");
    writeFileSync(join(backupsFolder(), "half", "backup.json"), "{ cut");
    writeFileSync(join(backupsFolder(), "loose.txt"), "a file\n");
    for (let day = 0; day < 4; day++) {
      await backups.backUp();
      clock.advance(MS_PER_DAY);
    }
    const undated = { ...ManifestSchema.parse(manifestOf("2026-12-26T090000.000Z")), madeAt: "not a time" };
    writeFileSync(join(backupsFolder(), "undated", "backup.json"), JSON.stringify(undated));
    await backups.backUp();

    expect(folders()).toEqual(
      ["2026-12-26T090000.000Z", "2026-12-27T090000.000Z", ...foreign, "loose.txt"].sort(),
    );
    expect(readFileSync(join(backupsFolder(), "notes", "mine.txt"), "utf8")).toBe("kept\n");
    // A list whose time is no time is the list of no backup: nothing counts it, nor says when it was taken.
    expect(backupsOf(dataDir).map(({ madeAtMs }) => madeAtMs)).toEqual([
      START_MS + 3 * MS_PER_DAY,
      START_MS + 4 * MS_PER_DAY,
    ]);
    expect(told().flatMap(({ wrong }) => wrong)).toEqual([]);
  });

  it.runIf(mayBeRefused)(
    "whose list cannot be read is told at each look, and is neither counted nor deleted until it can be",
    async () => {
      const { clock, backups, told } = backingUp(1);
      const listShut = { about: THE_BACKUP, wrong: [unreadableList(FIRST, "EACCES")] };
      await backups.backUp();
      chmodSync(listOf(FIRST), 0o000);
      try {
        for (let day = 1; day <= 3; day++) {
          clock.advance(MS_PER_DAY);
          await backups.backUp();
        }
        expect(folders()).toEqual([FIRST, "2026-12-26T090000.000Z"]);
        expect(existsSync(join(backupsFolder(), FIRST, DATABASE_FILE))).toBe(true);
        expect(backupsOf(dataDir).map(({ madeAtMs }) => madeAtMs)).toEqual([START_MS + 3 * MS_PER_DAY]);
        await backups.backUp();
        expect(told()).toEqual([{ about: THE_BACKUP, wrong: [] }, listShut, listShut, listShut, listShut]);
      } finally {
        chmodSync(listOf(FIRST), 0o600);
      }

      await backups.backUp();
      expect(told().at(-1)).toEqual({ about: THE_BACKUP, wrong: [] });
      clock.advance(MS_PER_DAY);
      await backups.backUp();
      expect(folders()).toEqual(["2026-12-27T090000.000Z"]);
    },
  );

  it("that fails is told beside each one whose list cannot be read, until one is taken", async () => {
    const { clock, backups, told } = backingUp();
    const shut = ["shut-1", "shut-2"];
    for (const name of shut) mkdirSync(join(backupsFolder(), name, MANIFEST_FILE), { recursive: true });
    const unreadable = shut.map((name) => unreadableList(name, "EISDIR"));
    breakTheDatabase();
    await backups.backUp();
    await backups.backUp();
    mendTheDatabase();
    clock.advance(MS_PER_DAY);
    await backups.backUp();

    const inAnyOrder = told().map(({ wrong }) => [...wrong].sort());
    expect(inAnyOrder).toEqual([
      [DATABASE_NOT_BACKED_UP, ...unreadable],
      [DATABASE_NOT_BACKED_UP, ...unreadable],
      unreadable,
    ]);
  });

  it("that fails is told at each look while it stands, leaves nothing behind, and is tried again only a day later", async () => {
    const { clock, backups, told } = backingUp();
    breakTheDatabase();
    await backups.backUp();

    expect(folders()).toEqual([]);
    expect(told()).toEqual([{ about: THE_BACKUP, wrong: [DATABASE_NOT_BACKED_UP] }]);

    // Mended now, the backup would be taken: it is not, as the day since the failure has not passed.
    mendTheDatabase();
    clock.advance(MS_PER_DAY - 1);
    await backups.backUp();
    expect(folders()).toEqual([]);
    expect(told()).toHaveLength(2);
    expect(told().at(-1)).toEqual(told()[0]);

    clock.advance(1);
    await backups.backUp();
    expect(folders()).toEqual(["2026-12-24T090000.000Z"]);
    expect(told().at(-1)).toEqual({ about: THE_BACKUP, wrong: [] });
  });

  it("that fails, and then the clock is set back past the failure, is tried again at once", async () => {
    const { clock, backups, told } = backingUp();
    breakTheDatabase();
    await backups.backUp();
    mendTheDatabase();
    clock.advance(-MS_PER_DAY);
    await backups.backUp();

    expect(folders()).toEqual(["2026-12-22T090000.000Z"]);
    expect(told().at(-1)).toEqual({ about: THE_BACKUP, wrong: [] });
  });

  it("is taken and kept beside one that says it was taken later than now, which counts once the clock reaches it", async () => {
    const { clock, backups } = backingUp(1);
    // Taken while the clock of the machine was two days ahead, and set right since.
    const ahead = InstantSchema.parse(START_MS + 2 * MS_PER_DAY);
    await backup(dataDir, [], join(backupsFolder(), "ahead"), ahead);
    await backups.backUp();
    // The one kept is the one taken now: the one dated ahead takes the place of none.
    expect(folders()).toEqual([FIRST, "ahead"]);

    // The one taken now is the newest that counts: the next is a day later, not at every look.
    clock.advance(MS_PER_DAY - 1);
    await backups.backUp();
    expect(folders()).toEqual([FIRST, "ahead"]);
    clock.advance(1);
    await backups.backUp();
    expect(folders()).toEqual(["2026-12-24T090000.000Z", "ahead"]);

    // Once the clock reaches it, it is a backup as any other: the newest, and then the oldest.
    clock.advance(MS_PER_DAY);
    await backups.backUp();
    expect(folders()).toEqual(["2026-12-24T090000.000Z", "ahead"]);
    clock.advance(MS_PER_DAY);
    await backups.backUp();
    expect(folders()).toEqual(["2026-12-26T090000.000Z"]);
  });

  it("that fails where a folder of the same name is leaves that folder as it was", async () => {
    const { backups, told } = backingUp();
    mkdirSync(join(backupsFolder(), FIRST), { recursive: true });
    writeFileSync(join(backupsFolder(), FIRST, "mine.txt"), "kept\n");
    await backups.backUp();

    expect(readdirSync(join(backupsFolder(), FIRST))).toEqual(["mine.txt"]);
    expect(told()).toEqual([{ about: THE_BACKUP, wrong: [expect.stringContaining("is not empty")] }]);
  });

  it("goes by when each backup was taken, not by the name of its folder", async () => {
    const { clock, backups } = backingUp(1);
    await backups.backUp();
    renameSync(join(backupsFolder(), FIRST), join(backupsFolder(), "zz-renamed"));
    clock.advance(MS_PER_DAY);
    await backups.backUp();

    expect(folders()).toEqual(["2026-12-24T090000.000Z"]);
  });

  it("that fails before it made its folder is told all the same", async () => {
    const { backups, told } = backingUp();
    symlinkSync(join(dataDir, "nowhere"), backupsFolder());
    await backups.backUp();

    expect(told()).toEqual([
      { about: THE_BACKUP, wrong: [expect.stringMatching(/^No backup of the database was taken\. ./)] },
    ]);
  });
});
