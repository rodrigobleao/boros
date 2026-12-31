import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { type CopyOfUpdateSought, findCopyOfUpdate, putCopyInPlace } from "../index.ts";
import { MIGRATIONS, THE_INSTALLATION_RECORDS } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";
import { openStoreOfNewerBoros } from "../testing/index.ts";
import {
  copyFilesLeftByDeath,
  copyOf,
  DURING_TRIAL,
  EARLIER_MOVE,
  givenUpOf,
  inDatabase,
  KEPT,
  killProcessAfterWriting,
  MOVE,
  NEWER_VERSION,
  REFUSAL,
  readWhole,
  TAKEN,
  TWO_CHANGES,
  writeStoreOfEarlierVersion,
  writeStoreOfFailedVersion,
} from "../testing/store-of-update.ts";

const root = mkdtempSync(join(tmpdir(), "boros-copy-of-update-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const newFile = () => join(mkdtempSync(join(root, "data-")), "boros.db");

async function failedVersion(): Promise<string> {
  const file = newFile();
  await writeStoreOfFailedVersion(file);
  return file;
}

function contentOfFolder(file: string): Record<string, string> {
  const folder = dirname(file);
  const names = readdirSync(folder).sort();
  return Object.fromEntries(names.map((name) => [name, readFileSync(join(folder, name), "base64")]));
}

const PAGE_BYTES = 4096;
const NO_DATABASE = "no database at all ".repeat(PAGE_BYTES);
const FOUR_HUNDRED_LOOKS =
  "insert into looks (organization, project, run, body) with recursive n(i) as (select 1 union all select i + 1 from n where i < 400) select 'acme', 'shop', 'run ' || i, hex(randomblob(500)) from n";

const none = (reason: string, why: unknown) => ({ kind: "none", reason, why });

describe("the copy that belongs to an update", () => {
  it("is the one made before its tables changed, and looking at it changes nothing", async () => {
    const file = await failedVersion();
    const before = contentOfFolder(file);
    const { left, taken } = MOVE;
    expect(findCopyOfUpdate(file, { left, taken })).toEqual<CopyOfUpdateSought>({
      kind: "found",
      copy: { path: copyOf(file), move: { left, taken } },
    });
    expect(contentOfFolder(file)).toEqual(before);
  });

  it("keeps the last writes that a killed process left beside it as they are", async () => {
    const file = await failedVersion();
    const opened = new DatabaseSync(copyOf(file));
    opened.exec("pragma journal_mode = wal; insert into streams (stream) values ('looked-at');");
    const left = copyFilesLeftByDeath(file, newFile());
    opened.close();
    const lastWrites = readFileSync(`${copyOf(left)}-wal`);
    expect(findCopyOfUpdate(left, MOVE).kind).toBe("found");
    expect(readFileSync(`${copyOf(left)}-wal`).equals(lastWrites)).toBe(true);
  });

  it("is found by the version that the last writes of a killed process gave the database", async () => {
    const file = newFile();
    await writeStoreOfEarlierVersion(file);
    killProcessAfterWriting(file, DURING_TRIAL);
    expect(existsSync(`${file}-wal`)).toBe(true);
    expect(findCopyOfUpdate(file, MOVE).kind).toBe("found");
  });

  it("is missing when no file has its name, also when the copy of another version is there", async () => {
    const file = await failedVersion();
    copyFileSync(copyOf(file), copyOf(file, NEWER_VERSION - 1));
    rmSync(copyOf(file));
    const why = `There is no copy of the database from before version ${NEWER_VERSION}, at ${copyOf(file)}.`;
    expect(findCopyOfUpdate(file, MOVE)).toEqual(none("missing", why));
  });

  it("is missing, and the store given up is said to be unreadable, when that is all there is", async () => {
    const file = await failedVersion();
    rmSync(copyOf(file));
    writeFileSync(givenUpOf(file), NO_DATABASE);
    const start = `There is no copy of the database from before version ${NEWER_VERSION}, at ${copyOf(file)}. Whether the store given up, ${givenUpOf(file)}, is the one of this update cannot be read: `;
    const sought = findCopyOfUpdate(file, MOVE);
    expect(sought).toEqual(none("missing", `${start}file is not a database`));
  });

  it("is damaged when it does not open as a database", async () => {
    const file = await failedVersion();
    writeFileSync(copyOf(file), NO_DATABASE);
    const said = `The copy ${copyOf(file)} does not open as a database: file is not a database`;
    expect(findCopyOfUpdate(file, MOVE)).toEqual(none("damaged", said));
  });

  it("is damaged when a page of it is spoiled, and is said to be not whole", async () => {
    const file = await failedVersion();
    inDatabase(copyOf(file), (copy) => copy.exec(FOUR_HUNDRED_LOOKS));
    const spoiled = openSync(copyOf(file), "r+");
    writeSync(spoiled, Buffer.alloc(PAGE_BYTES, 7), 0, PAGE_BYTES, 60 * PAGE_BYTES);
    closeSync(spoiled);
    const why = `The copy ${copyOf(file)} is not whole: database disk image is malformed`;
    expect(findCopyOfUpdate(file, MOVE)).toEqual(none("damaged", why));
  });

  it("is damaged when rows of it break a rule of their table, and each is said on a line", async () => {
    const file = await failedVersion();
    const [asMade, asSpoiled] = ["name text         )", "name text not null)"];
    inDatabase(copyOf(file), (copy) => {
      copy.exec(`create table spoiled (${asMade}; insert into spoiled values (null), (null);`);
    });
    const written = readFileSync(copyOf(file), "latin1");
    expect(written).toContain(asMade);
    writeFileSync(copyOf(file), written.replace(asMade, asSpoiled), "latin1");
    const broken = "NULL value in spoiled.name";
    const why = `The copy ${copyOf(file)} is not whole: ${broken}\n${broken}`;
    expect(findCopyOfUpdate(file, MOVE)).toEqual(none("damaged", why));
  });

  it.each([NEWER_VERSION, NEWER_VERSION + 1])(
    "is no way back when it is at version %i, which is not earlier than the one of the database",
    async (version) => {
      const file = await failedVersion();
      inDatabase(copyOf(file), (copy) => copy.exec(`pragma user_version = ${version}`));
      const why = `The copy ${copyOf(file)} is at version ${version}, which is not earlier than the one of the database, ${NEWER_VERSION}.`;
      expect(findCopyOfUpdate(file, MOVE)).toEqual(none("notEarlier", why));
    },
  );

  it("is found when it is one version earlier", async () => {
    const file = await failedVersion();
    inDatabase(copyOf(file), (copy) => copy.exec(`pragma user_version = ${NEWER_VERSION - 1}`));
    expect(findCopyOfUpdate(file, MOVE).kind).toBe("found");
  });
});

describe("the copy of an earlier update", () => {
  const ofEarlier = (file: string) =>
    none("ofEarlierUpdate", `The copy ${copyOf(file)} was made by an earlier update, and not by this one.`);

  it("is never taken for the one of an update that changed no table", async () => {
    const file = newFile();
    await writeStoreOfEarlierVersion(file, [EARLIER_MOVE]);
    const store = openStoreOfNewerBoros(file, TWO_CHANGES);
    await store.transaction((tx) => tx.recordInstallation(MOVE));
    store.close();
    expect(findCopyOfUpdate(file, MOVE)).toEqual(ofEarlier(file));
    expect(findCopyOfUpdate(file, EARLIER_MOVE).kind).toBe("found");
  });

  it.each([
    ["left another commit", { ...MOVE, left: EARLIER_MOVE.left }],
    ["took another commit", { ...MOVE, taken: EARLIER_MOVE.left }],
  ])("is told by a last move that %s", async (_what, move) => {
    const file = await failedVersion();
    expect(findCopyOfUpdate(file, move)).toEqual(ofEarlier(file));
  });

  it("is what a copy is taken for when its last move cannot be read", async () => {
    const file = await failedVersion();
    inDatabase(copyOf(file), (copy) =>
      copy.exec("insert into installation_records (kind, body) values ('runtimeMoved', '{}')"),
    );
    expect(findCopyOfUpdate(file, MOVE)).toEqual(ofEarlier(file));
  });

  it("is what a copy is taken for when it holds no move, or was made before moves were kept", async () => {
    const file = await failedVersion();
    inDatabase(copyOf(file), (copy) => copy.exec("delete from installation_records"));
    expect(findCopyOfUpdate(file, MOVE)).toEqual(ofEarlier(file));

    rmSync(copyOf(file));
    const changes = MIGRATIONS.slice(0, MIGRATIONS.indexOf(THE_INSTALLATION_RECORDS));
    inDatabase(copyOf(file), (copy) => copy.exec(changes.join("\n")));
    expect(findCopyOfUpdate(file, MOVE)).toEqual(ofEarlier(file));
  });
});

describe("a copy that a death left in the middle of a write", () => {
  it("is found whole after a death in the middle of a write to it", async () => {
    const file = await failedVersion();
    const cut = join(dirname(newFile()), basename(copyOf(file)));
    inDatabase(copyOf(file), (copy) => {
      copy.exec("pragma cache_size = 1; begin immediate; delete from installation_records;");
      copy.exec(FOUR_HUNDRED_LOOKS);
      copyFileSync(copyOf(file), cut);
      copyFileSync(`${copyOf(file)}-journal`, `${cut}-journal`);
      copy.exec("rollback");
    });
    copyFileSync(cut, copyOf(file));
    copyFileSync(`${cut}-journal`, `${copyOf(file)}-journal`);

    expect(findCopyOfUpdate(file, MOVE).kind).toBe("found");
    expect(putCopyInPlace(file, REFUSAL)).toEqual({ kind: "inPlace" });
    expect(await readWhole(new SqliteStore(file))).toMatchObject({ streams: [KEPT], events: [1] });
  });
});

describe("a copy that is in place already", () => {
  it("is said to be, for its own move alone, until a later update moves the runtime", async () => {
    const file = await failedVersion();
    expect(putCopyInPlace(file, REFUSAL)).toEqual({ kind: "inPlace" });
    const why = `The copy made by this update is in place already, at ${file}.`;
    expect(findCopyOfUpdate(file, MOVE)).toEqual(none("inPlaceAlready", why));
    expect(findCopyOfUpdate(file, EARLIER_MOVE)).toMatchObject({ reason: "missing" });

    const store = new SqliteStore(file);
    await store.transaction((tx) => tx.recordInstallation({ ...MOVE, taken: EARLIER_MOVE.left }));
    store.close();
    expect(findCopyOfUpdate(file, MOVE)).toMatchObject({ reason: "missing" });
  });

  it("is not said to be when the store given up is of another move, or at no later version", async () => {
    const file = await failedVersion();
    rmSync(copyOf(file));
    const why = `There is no copy of the database from before version ${NEWER_VERSION}, at ${copyOf(file)}.`;
    copyFileSync(file, givenUpOf(file));
    expect(findCopyOfUpdate(file, MOVE)).toEqual(none("missing", why));

    inDatabase(givenUpOf(file), (kept) => {
      kept.exec(`pragma user_version = ${NEWER_VERSION + 1}`);
      kept.exec(`delete from installation_records where body like '%"taken":"${TAKEN}"%'`);
    });
    expect(findCopyOfUpdate(file, MOVE)).toEqual(none("missing", why));
  });
});
