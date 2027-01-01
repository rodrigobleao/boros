import {
  CommitIdSchema,
  type KnownOfEntryBatch,
  KnownOfEntryBatchSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Awaitable, Origin, WorkStore } from "../ports.ts";

const originNamed = (organization: string, project: string): Origin => ({
  organization: OrganizationIdSchema.parse(organization),
  project: ProjectIdSchema.parse(project),
});
const SHOP_OF_ACME = originNamed("acme", "shop");
const BLOG_OF_ACME = originNamed("acme", "blog");
const SHOP_OF_RIVAL = originNamed("rival", "shop");
const BLOG_OF_RIVAL = originNamed("rival", "blog");

const standing = (stream: string, letter: string) => ({
  stream,
  head: CommitIdSchema.parse(letter.repeat(40)),
});

const CLOSED_AFTER_REFUSAL = KnownOfEntryBatchSchema.parse({
  nextMayHave: 2,
  alone: ["maps"],
  batch: {
    stage: "closed",
    standing: [standing("books", "a"), standing("music", "b")],
    left: ["toys"],
    putOnAnother: ["music", "games"],
  },
});
const GATHERING = KnownOfEntryBatchSchema.parse({
  alone: [],
  batch: { stage: "gathering", standing: [standing("films", "c")], left: [], putOnAnother: [] },
});
const NONE_STANDS = KnownOfEntryBatchSchema.parse({
  nextMayHave: 1,
  alone: ["books", "music"],
  batch: { stage: "gathering", standing: [], left: [], putOnAnother: [] },
});

const UNREADABLE: readonly (readonly [string, KnownOfEntryBatch])[] = [
  ["a next batch of no stream", { ...GATHERING, nextMayHave: 0 }],
  ["a next batch of a part of a stream", { ...GATHERING, nextMayHave: 1.5 }],
];

const keepBatch = (store: WorkStore, origin: Origin, known: KnownOfEntryBatch) =>
  store.transaction((tx) => tx.keepKnownOfEntryBatch(origin, known));
const batchIn = (store: WorkStore, origin = SHOP_OF_ACME) =>
  store.transaction((tx) => tx.knownOfEntryBatchIn(origin));

export function describeEntryBatches(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, as the record of the streams that enter together`, () => {
    it("has none for a project that never had one, and gives the one that is kept whole, also after a process starts again", async () => {
      const store = await open();
      expect(await batchIn(store)).toBeUndefined();
      await keepBatch(store, SHOP_OF_ACME, CLOSED_AFTER_REFUSAL);
      expect(await batchIn(store)).toStrictEqual(CLOSED_AFTER_REFUSAL);
      const restarted = await again(store);
      expect(await batchIn(restarted)).toStrictEqual(CLOSED_AFTER_REFUSAL);
      await restarted.close();
    });

    it("keeps one for a project, the last one, with nothing left of the one before, the same when kept twice", async () => {
      const store = await open();
      await keepBatch(store, SHOP_OF_ACME, CLOSED_AFTER_REFUSAL);
      for (let time = 0; time < 2; time += 1) {
        await keepBatch(store, SHOP_OF_ACME, GATHERING);
        expect(await batchIn(store)).toStrictEqual(GATHERING);
      }
      await store.close();
    });

    it("never answers with the one of another project, or of a project of the same name in another organization", async () => {
      const store = await open();
      await keepBatch(store, SHOP_OF_ACME, CLOSED_AFTER_REFUSAL);
      for (const other of [BLOG_OF_ACME, SHOP_OF_RIVAL, BLOG_OF_RIVAL])
        expect(await batchIn(store, other)).toBeUndefined();

      await keepBatch(store, BLOG_OF_ACME, GATHERING);
      await keepBatch(store, SHOP_OF_RIVAL, NONE_STANDS);
      expect(await batchIn(store)).toEqual(CLOSED_AFTER_REFUSAL);
      expect(await batchIn(store, BLOG_OF_ACME)).toEqual(GATHERING);
      expect(await batchIn(store, SHOP_OF_RIVAL)).toEqual(NONE_STANDS);
      expect(await batchIn(store, BLOG_OF_RIVAL)).toBeUndefined();

      await keepBatch(store, SHOP_OF_ACME, NONE_STANDS);
      expect(await batchIn(store)).toEqual(NONE_STANDS);
      expect(await batchIn(store, BLOG_OF_ACME)).toEqual(GATHERING);
      await store.close();
    });

    it("keeps nothing of a transaction that fails halfway, and the one from before stays", async () => {
      const store = await open();
      const cut = new Error("The process died.");
      const keepAndDie = (known: KnownOfEntryBatch) =>
        store.transaction(async (tx) => {
          await tx.keepKnownOfEntryBatch(SHOP_OF_ACME, known);
          expect(await tx.knownOfEntryBatchIn(SHOP_OF_ACME)).toEqual(known);
          throw cut;
        });
      await expect(keepAndDie(GATHERING)).rejects.toThrow(cut);
      expect(await batchIn(store)).toBeUndefined();
      await keepBatch(store, SHOP_OF_ACME, CLOSED_AFTER_REFUSAL);
      await expect(keepAndDie(GATHERING)).rejects.toThrow(cut);
      expect(await batchIn(store)).toEqual(CLOSED_AFTER_REFUSAL);
      await store.close();
    });

    it.each(UNREADABLE)(
      "has none where the one kept cannot be read, as %s, gives the one of another project, and keeps the next",
      async (_, unreadable) => {
        const store = await open();
        await keepBatch(store, SHOP_OF_ACME, unreadable);
        await keepBatch(store, BLOG_OF_ACME, CLOSED_AFTER_REFUSAL);
        expect(await batchIn(store)).toBeUndefined();
        expect(await batchIn(store, BLOG_OF_ACME)).toEqual(CLOSED_AFTER_REFUSAL);
        await keepBatch(store, SHOP_OF_ACME, GATHERING);
        expect(await batchIn(store)).toEqual(GATHERING);
        await store.close();
      },
    );
  });
}
