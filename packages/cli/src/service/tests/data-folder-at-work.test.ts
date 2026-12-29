import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listTroublesToShow, subjectThatMayWorkAgain, type WorkStore } from "@boros/application";
import { handClock, MemoryStore, testApplication } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { work } from "../../commands/commands.ts";
import { LOCK_FILE } from "../../constants.ts";
import { TroublesSaidOnce } from "../../shared/troubles.ts";
import { takeDataFolderToWork } from "../data-folder-at-work.ts";

const DISK = subjectThatMayWorkAgain("the disk");

let dataDir: string;
let lock: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-data-folder-"));
  lock = join(dataDir, LOCK_FILE);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dataDir, { recursive: true, force: true });
});

function borosOver(store: WorkStore) {
  const troubles = new TroublesSaidOnce(() => {});
  return testApplication({ store, clock: handClock(), troubles });
}

const wordsShownOf = async (app: ReturnType<typeof borosOver>) =>
  (await listTroublesToShow(app)).map(({ words }) => words);

describe("the data folder of a boros that works", () => {
  it("keeps the troubles that are told while it is held, without what the boros before left, and none told by whoever does not hold it", async () => {
    const store = new MemoryStore();
    const before = borosOver(store);
    const heldBefore = await takeDataFolderToWork(before, dataDir);
    before.troubles.tell(DISK, ["The disk is short."]);
    await heldBefore.giveBack();
    expect(await wordsShownOf(before)).toEqual(["The disk is short."]);

    const app = borosOver(store);
    const held = await takeDataFolderToWork(app, dataDir);
    expect(await wordsShownOf(app)).toEqual([]);
    const command = borosOver(store);
    command.troubles.tell(DISK, ["Told by a command that only reads."]);
    app.troubles.tell(DISK, ["The disk cannot be read."]);
    await held.giveBack();
    app.troubles.tell(DISK, []);
    expect(await wordsShownOf(app)).toEqual(["The disk cannot be read."]);
  });

  it("is given back only once the last trouble that was told is written", async () => {
    const store = new MemoryStore();
    const app = borosOver(store);
    const held = await takeDataFolderToWork(app, dataDir);
    const door = Promise.withResolvers<void>();
    const busy = store.transaction(() => door.promise);
    app.troubles.tell(DISK, ["The disk is short."]);
    const givenBack = held.giveBack();
    await new Promise((resolve) => setImmediate(resolve));
    expect(existsSync(lock)).toBe(true);

    door.resolve();
    await busy;
    await givenBack;
    expect(existsSync(lock)).toBe(false);
    expect(await wordsShownOf(app)).toEqual(["The disk is short."]);
  });

  it("is left to the next boros when the store cannot drop what the one before left", async () => {
    const store = new MemoryStore();
    vi.spyOn(store, "transaction").mockRejectedValueOnce(new Error("The database is locked."));
    await expect(takeDataFolderToWork(borosOver(store), dataDir)).rejects.toThrow("The database is locked.");
    expect(existsSync(lock)).toBe(false);
  });

  it("says a write that failed on the error output of boros", async () => {
    const written: unknown[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => written.push(chunk) > 0);
    const store = new MemoryStore();
    const app = borosOver(store);
    const held = await takeDataFolderToWork(app, dataDir);
    vi.spyOn(store, "transaction").mockRejectedValueOnce(new Error("The database is locked."));
    app.troubles.tell(DISK, ["The disk is short."]);
    await held.giveBack();
    expect(written).toEqual([
      "boros: The store could not be told which troubles are open, so what it shows of them is behind. The database is locked.\n",
    ]);
  });
});

describe("the troubles of a boros that is told to run", () => {
  it("are kept for whoever asks after it ended, and those of the run before are not", async () => {
    const store = new MemoryStore();
    await store.transaction((tx) =>
      tx.replaceOpenTroubles(subjectThatMayWorkAgain("the work"), [
        { words: "Left by the one before.", since: handClock().now() },
      ]),
    );
    const app = borosOver(store);
    app.disk.freeBytes = () => Promise.reject(new Error("The volume is away."));
    await work(app, dataDir);
    expect(await wordsShownOf(app)).toEqual([
      "The free space of the disk of the data folder could not be read. The volume is away.",
    ]);
    expect(existsSync(lock)).toBe(false);
  });
});
