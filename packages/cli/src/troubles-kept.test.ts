import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkStore } from "@boros/application";
import { handClock, MemoryStore, TEST_POLICY } from "@boros/application/testing";
import { SqliteStore } from "@boros/store-sqlite";
import { describe, expect, it } from "vitest";
import { storeClosedAfterTroublesAreRecorded, TroublesSaidOnce } from "./troubles.ts";

const MAP_OF_SHOP = "the map of the project shop";
const MAP_OF_BLOG = "the map of the project blog";
const noGit = `${MAP_OF_SHOP} could not be made, and its planner goes without one: no git`;
const noDisk = `${MAP_OF_SHOP} could not be made, and its planner goes without one: no disk`;

function troublesKeptInGatedStore(store: WorkStore = new MemoryStore()) {
  const said: string[] = [];
  let opened = () => {};
  let shut = Promise.resolve();
  const hold = () => {
    shut = new Promise((resolve) => {
      opened = resolve;
    });
  };
  const gated: WorkStore = {
    transaction: (work) => {
      const waiting = shut;
      shut = Promise.resolve();
      return waiting.then(() => store.transaction(work));
    },
    close: () => store.close(),
  };
  const keeper = { store: gated, clock: handClock(), policy: TEST_POLICY };
  const troubles = new TroublesSaidOnce((words) => said.push(words), keeper);
  const kept = async () =>
    (await store.transaction((tx) => tx.troublesOldestFirst())).map((t) => [t.about, t.words]);
  return { said, troubles, store: gated, hold, open: () => opened(), kept };
}

describe("the troubles of boros, as they are kept", () => {
  it("keep each telling in the words it was said in, until its thing is told with nothing wrong", async () => {
    const { said, troubles, kept } = troublesKeptInGatedStore();
    troubles.tell(MAP_OF_SHOP, ["no  git\n", "y".repeat(1_001), "no git"]);
    troubles.tell(MAP_OF_BLOG, [noDisk]);
    await troubles.everyTellingKept();
    const cut = `${"y".repeat(994)} [cut]`;
    expect(said).toEqual(["no git", cut, noDisk]);
    expect(await kept()).toEqual([
      [MAP_OF_BLOG, noDisk],
      [MAP_OF_SHOP, "no git"],
      [MAP_OF_SHOP, cut],
    ]);
    troubles.tell(MAP_OF_SHOP, []);
    await troubles.everyTellingKept();
    expect(await kept()).toEqual([[MAP_OF_BLOG, noDisk]]);
  });

  it("keep and say the words of a program without the sequences that command a terminal", async () => {
    const { said, troubles, kept } = troublesKeptInGatedStore();
    troubles.tell(MAP_OF_SHOP, ["\u001b]0;owned\u0007no \u001b[31m git \u001b[0m"]);
    await troubles.everyTellingKept();
    expect(said).toEqual(["no git"]);
    expect(await kept()).toEqual([[MAP_OF_SHOP, "no git"]]);
  });

  it("keep the same when the same thing is told twice", async () => {
    const { troubles, store } = troublesKeptInGatedStore();
    troubles.tell(MAP_OF_SHOP, [noGit, noDisk]);
    await troubles.everyTellingKept();
    const once = await store.transaction((tx) => tx.troublesOldestFirst());
    troubles.tell(MAP_OF_SHOP, [noGit, noDisk]);
    await troubles.everyTellingKept();
    expect(await store.transaction((tx) => tx.troublesOldestFirst())).toEqual(once);
  });

  it("are recorded one after another, in the order they were told", async () => {
    const { troubles, hold, open, kept } = troublesKeptInGatedStore();
    hold();
    troubles.tell(MAP_OF_SHOP, [noGit]);
    troubles.tell(MAP_OF_BLOG, [noDisk]);
    troubles.tell(MAP_OF_SHOP, []);
    open();
    await troubles.everyTellingKept();
    expect(await kept()).toEqual([[MAP_OF_BLOG, noDisk]]);
  });

  it("that could not be kept are said, once while that lasts and again when it comes back, and never thrown", async () => {
    let broken = true;
    const memory = new MemoryStore();
    const failing: WorkStore = {
      transaction: (work) =>
        broken ? Promise.reject(new Error("the disk\nis full")) : memory.transaction(work),
      close: () => memory.close(),
    };
    const { said, troubles } = troublesKeptInGatedStore(failing);
    const lost = "The troubles could not be kept, and are only said here: the disk is full";
    expect(() => troubles.tell(MAP_OF_SHOP, [noGit])).not.toThrow();
    troubles.tell(MAP_OF_SHOP, [noGit]);
    await troubles.everyTellingKept();
    expect(said).toEqual([noGit, lost]);
    broken = false;
    troubles.tell(MAP_OF_SHOP, [noGit]);
    await troubles.everyTellingKept();
    broken = true;
    troubles.tell(MAP_OF_SHOP, [noGit]);
    await troubles.everyTellingKept();
    expect(said).toEqual([noGit, lost, lost]);
  });

  it("are all kept before the store closes", async () => {
    const memory = new MemoryStore();
    const closed: unknown[] = [];
    const watched: WorkStore = {
      transaction: (work) => memory.transaction(work),
      close: async () => void closed.push(await memory.transaction((tx) => tx.troublesOldestFirst())),
    };
    const { troubles, store, hold, open } = troublesKeptInGatedStore(watched);
    hold();
    troubles.tell(MAP_OF_SHOP, [noGit]);
    const closing = storeClosedAfterTroublesAreRecorded(store, troubles).close();
    open();
    await closing;
    expect(closed).toEqual([[expect.objectContaining({ about: MAP_OF_SHOP, words: noGit })]]);
  });

  it("are all kept before the store closes, also those told while it waits to close", async () => {
    const memory = new MemoryStore();
    const closed: unknown[] = [];
    const watched: WorkStore = {
      transaction: (work) => memory.transaction(work),
      close: async () => void closed.push(await memory.transaction((tx) => tx.troublesOldestFirst())),
    };
    const { said, troubles, store, hold, open } = troublesKeptInGatedStore(watched);
    hold();
    troubles.tell(MAP_OF_SHOP, [noGit]);
    const closing = storeClosedAfterTroublesAreRecorded(store, troubles).close();
    troubles.tell(MAP_OF_BLOG, [noDisk]);
    open();
    await closing;
    expect(closed).toEqual([
      [
        expect.objectContaining({ about: MAP_OF_BLOG, words: noDisk }),
        expect.objectContaining({ about: MAP_OF_SHOP, words: noGit }),
      ],
    ]);
    expect(said).toEqual([noGit, noDisk]);
  });

  it("are only said once the store is closed", async () => {
    const memory = new MemoryStore();
    const watched: WorkStore = { transaction: (work) => memory.transaction(work), close: () => {} };
    const { said, troubles, store } = troublesKeptInGatedStore(watched);
    await storeClosedAfterTroublesAreRecorded(store, troubles).close();
    troubles.tell(MAP_OF_SHOP, [noGit]);
    await troubles.everyTellingKept();
    expect(said).toEqual([noGit]);
    expect(await memory.transaction((tx) => tx.troublesOldestFirst())).toEqual([]);
  });

  it("record nothing wrong each time, so that a trouble that another boros told since of that thing is over", async () => {
    const folder = mkdtempSync(join(tmpdir(), "boros-troubles-kept-"));
    const file = join(folder, "boros.db");
    const stores = [new SqliteStore(file), new SqliteStore(file)] as const;
    try {
      const [serving, beside] = stores.map((store) => troublesKeptInGatedStore(store).troubles);
      if (!serving || !beside) throw new Error("There are two of them.");
      const kept = async () =>
        (await stores[0].transaction((tx) => tx.troublesOldestFirst())).map((t) => t.words);
      serving.tell(MAP_OF_SHOP, []);
      await serving.everyTellingKept();
      beside.tell(MAP_OF_SHOP, [noGit]);
      await beside.everyTellingKept();
      expect(await kept()).toEqual([noGit]);
      serving.tell(MAP_OF_SHOP, []);
      await serving.everyTellingKept();
      expect(await kept()).toEqual([]);
    } finally {
      for (const store of stores) store.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("record nothing wrong again when something was told after it before it was recorded", async () => {
    const { troubles, hold, open, kept } = troublesKeptInGatedStore();
    hold();
    troubles.tell(MAP_OF_SHOP, []);
    troubles.tell(MAP_OF_SHOP, [noGit]);
    open();
    await troubles.everyTellingKept();
    troubles.tell(MAP_OF_SHOP, []);
    await troubles.everyTellingKept();
    expect(await kept()).toEqual([]);
  });

  it("record nothing wrong again when that could not be recorded before", async () => {
    let broken = false;
    const memory = new MemoryStore();
    const failing: WorkStore = {
      transaction: (work) =>
        broken ? Promise.reject(new Error("the disk is full")) : memory.transaction(work),
      close: () => memory.close(),
    };
    const { troubles, kept } = troublesKeptInGatedStore(failing);
    troubles.tell(MAP_OF_SHOP, [noGit]);
    await troubles.everyTellingKept();
    broken = true;
    troubles.tell(MAP_OF_SHOP, []);
    await troubles.everyTellingKept();
    broken = false;
    troubles.tell(MAP_OF_SHOP, []);
    await troubles.everyTellingKept();
    expect(await kept()).toEqual([]);
  });
});
