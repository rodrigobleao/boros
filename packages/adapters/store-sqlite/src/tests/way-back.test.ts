import type { PathLike } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { findCopyOfUpdate, putCopyInPlace } from "../index.ts";
import { SCHEMA_VERSION } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";
import { openStoreOfNewerBoros } from "../testing/index.ts";
import {
  copyFilesLeftByDeath,
  copyOf,
  DURING_TRIAL,
  EARLIER_MOVE,
  expectEarlierVersionWorksWhole,
  givenUpOf,
  inDatabase,
  KEPT,
  killProcessAfterWriting,
  NAMES_ONCE_IN_PLACE,
  NEWER_VERSION,
  namesBeside,
  REFUSAL,
  readWhole,
  TWO_CHANGES,
  versionOf,
  writeStoreOfEarlierVersion,
  writeStoreOfFailedVersion,
} from "../testing/store-of-update.ts";

type CallOfDisk = (call: string) => void;
const { disk } = vi.hoisted(() => {
  const nothing: CallOfDisk = () => undefined;
  return { disk: { before: nothing } };
});

vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  const nameOf = (path: PathLike) => String(path).slice(String(path).lastIndexOf("/") + 1);
  return {
    ...real,
    rmSync: (path: PathLike, options: import("node:fs").RmOptions) => {
      disk.before(`remove ${nameOf(path)}`);
      real.rmSync(path, options);
    },
    linkSync: (from: PathLike, to: PathLike) => {
      disk.before(`link ${nameOf(from)} as ${nameOf(to)}`);
      real.linkSync(from, to);
    },
    renameSync: (from: PathLike, to: PathLike) => {
      disk.before(`rename ${nameOf(from)} to ${nameOf(to)}`);
      real.renameSync(from, to);
    },
    fsyncSync: (opened: number) => {
      disk.before("force the folder to the disk");
      real.fsyncSync(opened);
    },
  };
});

const { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } =
  await vi.importActual<typeof import("node:fs")>("node:fs");
const { tmpdir } = await import("node:os");

const root = mkdtempSync(join(tmpdir(), "boros-way-back-"));
const nothing: CallOfDisk = () => undefined;
afterAll(() => rmSync(root, { recursive: true, force: true }));
function stopLooking(): void {
  disk.before = nothing;
  vi.restoreAllMocks();
}
afterEach(stopLooking);

const newFile = () => join(mkdtempSync(join(root, "data-")), "boros.db");
const filesAsADeathLeavesThem = (file: string) => copyFilesLeftByDeath(file, newFile());

async function failedVersion(): Promise<string> {
  const file = newFile();
  await writeStoreOfFailedVersion(file);
  return file;
}

function beforeEachCall(look: CallOfDisk): void {
  let isLooking = false;
  const lookOnce: CallOfDisk = (call) => {
    if (isLooking) return;
    isLooking = true;
    try {
      look(call);
    } finally {
      isLooking = false;
    }
  };
  disk.before = lookOnce;
  const execute = DatabaseSync.prototype.exec;
  vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, statement) {
    lookOnce(statement);
    execute.call(this, statement);
  });
  const prepare = DatabaseSync.prototype.prepare;
  vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, statement) {
    lookOnce(statement);
    return prepare.call(this, statement);
  });
  const close = DatabaseSync.prototype.close;
  vi.spyOn(DatabaseSync.prototype, "close").mockImplementation(function (this: DatabaseSync) {
    lookOnce("close");
    close.call(this);
  });
}

describe("a store that gives way to the copy made before its tables changed", () => {
  it("is kept aside, and the earlier version reads the copy whole, with the refusal in it", async () => {
    const file = await failedVersion();
    const failed = statSync(file).ino;
    expect(putCopyInPlace(file, REFUSAL)).toEqual({ kind: "inPlace" });
    expect(statSync(givenUpOf(file)).ino).toBe(failed);
    await expectEarlierVersionWorksWhole(file);
  });

  it("changes nothing when it is asked again once it finished, also after the earlier version worked", async () => {
    const file = await failedVersion();
    putCopyInPlace(file, REFUSAL);
    await readWhole(new SqliteStore(file));
    const read = () => namesBeside(file).map((name) => readFileSync(join(dirname(file), name), "base64"));
    const before = read();
    const calls: string[] = [];
    disk.before = (call) => calls.push(call);
    expect(putCopyInPlace(file, REFUSAL)).toEqual({ kind: "inPlace" });
    expect(calls).toEqual([]);
    expect(read()).toEqual(before);
  });

  it("finishes when it is asked again after a death before and after each call of the disk", async () => {
    const file = await failedVersion();
    copyFileSync(file, givenUpOf(file));
    const failed = statSync(file).ino;
    const known = new Set([file, copyOf(file), givenUpOf(file)].map((path) => statSync(path).ino));
    const deaths: { readonly before: string; readonly left: string }[] = [];
    beforeEachCall((before) => {
      expect(existsSync(file)).toBe(true);
      const names = namesBeside(file);
      const stores = names.filter((name) => !/-(wal|shm|journal)$/.test(name));
      expect(stores.every((name) => known.has(statSync(join(dirname(file), name)).ino))).toBe(true);
      if (statSync(file).ino !== failed) expect(names).toEqual(NAMES_ONCE_IN_PLACE);
      deaths.push({ before, left: filesAsADeathLeavesThem(file) });
    });
    expect(putCopyInPlace(file, REFUSAL)).toEqual({ kind: "inPlace" });
    stopLooking();
    deaths.push({ before: "the end", left: filesAsADeathLeavesThem(file) });

    const changing = deaths
      .map(({ before }) => before)
      .filter((call) => !/^(select|pragma \w+$|close)/.test(call));
    expect(changing).toEqual([
      "pragma journal_mode = delete",
      "insert into installation_records (kind, name, body) values (?, ?, ?) on conflict do nothing",
      `remove ${basename(copyOf(file))}-wal`,
      `remove ${basename(copyOf(file))}-shm`,
      `remove ${basename(copyOf(file))}-journal`,
      "pragma locking_mode = exclusive; pragma journal_mode = delete; begin exclusive;",
      "remove boros.db-wal",
      "remove boros.db-shm",
      "remove boros.db-journal",
      "remove boros.db.given-up",
      "remove boros.db.given-up-wal",
      "remove boros.db.given-up-shm",
      "remove boros.db.given-up-journal",
      "link boros.db as boros.db.given-up",
      "force the folder to the disk",
      `rename ${basename(copyOf(file))} to boros.db`,
      "force the folder to the disk",
      "the end",
    ]);
    for (const { before, left } of deaths) {
      const isInPlace = versionOf(left) === SCHEMA_VERSION;
      const again = filesAsADeathLeavesThem(left);
      const works = isInPlace ? new SqliteStore(again) : openStoreOfNewerBoros(again, TWO_CHANGES);
      const streams = isInPlace ? [KEPT] : [KEPT, DURING_TRIAL];
      expect([before, (await readWhole(works)).streams]).toEqual([before, streams]);

      expect([before, putCopyInPlace(left, REFUSAL)]).toEqual([before, { kind: "inPlace" }]);
      await expectEarlierVersionWorksWhole(left);
    }
  });

  it("keeps the last writes that a killed process left beside it", async () => {
    const file = newFile();
    await writeStoreOfEarlierVersion(file);
    killProcessAfterWriting(file, DURING_TRIAL);
    expect(namesBeside(file)).toContain("boros.db-wal");
    expect(putCopyInPlace(file, REFUSAL)).toEqual({ kind: "inPlace" });
    await expectEarlierVersionWorksWhole(file);
  });

  it("takes the place of the one given up before, and of what was left beside that one and the copy", async () => {
    const file = await failedVersion();
    writeFileSync(givenUpOf(file), "an earlier store");
    for (const suffix of ["-wal", "-shm", "-journal"]) writeFileSync(`${givenUpOf(file)}${suffix}`, "stale");
    writeFileSync(`${file}-shm`, "stale");
    writeFileSync(`${copyOf(file)}-shm`, "stale");
    expect(putCopyInPlace(file, REFUSAL)).toEqual({ kind: "inPlace" });
    await expectEarlierVersionWorksWhole(file);
  });

  it("gives way to a copy that somebody opened with a boros, whose last writes are brought into it", async () => {
    const file = await failedVersion();
    const opened = new DatabaseSync(copyOf(file));
    opened.exec("pragma journal_mode = wal; insert into streams (stream) values ('looked-at');");
    const left = filesAsADeathLeavesThem(file);
    opened.close();
    expect(namesBeside(left)).toContain(`${basename(copyOf(left))}-wal`);
    expect(putCopyInPlace(left, REFUSAL)).toEqual({ kind: "inPlace" });
    expect(inDatabase(left, (store) => store.prepare("select stream from streams").all())).toEqual([
      { stream: KEPT },
      { stream: "looked-at" },
    ]);
    await expectEarlierVersionWorksWhole(left);
  });
});

describe("a store that does not give way", () => {
  const notPut = (file: string, said: string) => ({
    kind: "nothingMoved",
    why: `The copy ${copyOf(file)} was not put in the place of ${file}: ${said}`,
  });

  it("is one that any other connection has open, and nothing moved", async () => {
    const file = await failedVersion();
    writeFileSync(givenUpOf(file), "an earlier store");
    const store = openStoreOfNewerBoros(file, TWO_CHANGES);
    const names = namesBeside(file);
    expect(putCopyInPlace(file, REFUSAL)).toEqual(notPut(file, "database is locked"));
    expect(namesBeside(file)).toEqual(names);
    expect(readFileSync(givenUpOf(file), "utf8")).toBe("an earlier store");
    expect((await readWhole(store)).streams).toEqual([KEPT, DURING_TRIAL]);

    expect(putCopyInPlace(file, REFUSAL)).toEqual({ kind: "inPlace" });
    await expectEarlierVersionWorksWhole(file);
  });

  it("is one that another connection reads, also when it keeps no last writes beside it", async () => {
    const file = await failedVersion();
    const reader = new DatabaseSync(file);
    reader.exec("pragma journal_mode = delete; begin; select * from streams;");
    expect(putCopyInPlace(file, REFUSAL)).toEqual(notPut(file, "database is locked"));
    reader.close();
    expect(versionOf(file)).toBe(NEWER_VERSION);
  });

  it("is one whose copy is not the one of this update, for the reason that is found", async () => {
    const file = await failedVersion();
    const refusal = { ...REFUSAL, tried: EARLIER_MOVE.left };
    const sought = findCopyOfUpdate(file, { left: refusal.running, taken: refusal.tried });
    expect(putCopyInPlace(file, refusal)).toEqual({
      kind: "nothingMoved",
      why: sought.kind === "none" ? sought.why : "",
    });
    expect(versionOf(file)).toBe(NEWER_VERSION);
  });

  it.each(["insert into installation_records", "pragma locking_mode", "link", "rename"])(
    "is read whole by the version that wrote it after a failure of the disk at: %s",
    async (failing) => {
      const file = await failedVersion();
      beforeEachCall((call) => {
        if (call.startsWith(failing)) throw new Error("the disk is full");
      });
      expect(putCopyInPlace(file, REFUSAL)).toEqual(notPut(file, "the disk is full"));
      stopLooking();
      expect((await readWhole(openStoreOfNewerBoros(file, TWO_CHANGES))).streams).toEqual([
        KEPT,
        DURING_TRIAL,
      ]);
      expect(putCopyInPlace(file, REFUSAL)).toEqual({ kind: "inPlace" });
      await expectEarlierVersionWorksWhole(file);
    },
  );

  it("keeps out a boros that opened the store right before the exchange", async () => {
    const file = await failedVersion();
    const late: DatabaseSync[] = [];
    beforeEachCall((call) => {
      if (!call.startsWith("link")) return;
      const opened = new DatabaseSync(file);
      expect(() => opened.exec("pragma journal_mode = wal")).toThrow("database is locked");
      late.push(opened);
    });
    expect(putCopyInPlace(file, REFUSAL)).toEqual({ kind: "inPlace" });
    stopLooking();
    expect(late).toHaveLength(1);
    for (const opened of late) {
      expect(() => opened.exec("pragma journal_mode = wal")).toThrow();
      opened.close();
    }
    await expectEarlierVersionWorksWhole(file);
  });
});
