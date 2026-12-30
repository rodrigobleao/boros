import { InstantSchema, type KeptPlaces } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { EffectRefSchema } from "../agent/run-contract.ts";
import type { CheckOutOfTime } from "../installation/kept-places.ts";
import type { Awaitable, WorkStore } from "../ports.ts";

const atMs = (ms: number) => InstantSchema.parse(ms);

const FOUR_OPEN: KeptPlaces = {
  open: 4,
  lastReading: { at: atMs(90), reading: { kind: "read", loadPerProcessor: 1.25, freeBytes: 9_000 } },
  agreement: { on: "fits", since: atMs(60) },
  movedAt: atMs(30),
};
const TWO_OPEN_NEVER_MOVED: KeptPlaces = {
  open: 2,
  lastReading: { at: atMs(120), reading: { kind: "unread", why: "There is no such program." } },
  agreement: { on: "unread", since: atMs(120) },
};
const NO_PLACE_OPEN: KeptPlaces = { ...FOUR_OPEN, open: 0 };

const checkOutOfTime = (stream: string, effect: string, ms: number): CheckOutOfTime => ({
  round: EffectRefSchema.parse({ stream, id: effect }),
  at: atMs(ms),
});
const CHECK_OF_BOOKS = checkOutOfTime("sell-books", "effect-1", 50);

const keepIn = (store: WorkStore, places: KeptPlaces) => store.transaction((tx) => tx.keepPlaces(places));
const noteIn = (store: WorkStore, check: CheckOutOfTime) =>
  store.transaction((tx) => tx.noteCheckOutOfTime(check));
const factsIn = (store: WorkStore) =>
  store.transaction(async (tx) => ({
    places: await tx.keptPlaces(),
    check: await tx.lastCheckOutOfTime(),
  }));

export function describeKeptPlaces(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, as what keeps the open places and the last check out of time`, () => {
    it("has neither while nothing was kept, however often it is asked", async () => {
      const store = await open();
      expect(await factsIn(store)).toEqual({ places: undefined, check: undefined });
      expect(await factsIn(store)).toEqual({ places: undefined, check: undefined });
      await store.close();
    });

    it("gives the places whole, and the next ones take their place with nothing left of the ones before", async () => {
      const store = await open();
      await keepIn(store, FOUR_OPEN);
      expect((await factsIn(store)).places).toStrictEqual(FOUR_OPEN);
      for (let time = 0; time < 2; time += 1) {
        await keepIn(store, TWO_OPEN_NEVER_MOVED);
        expect((await factsIn(store)).places).toStrictEqual(TWO_OPEN_NEVER_MOVED);
      }
      await store.close();
    });

    it("gives the last check, which one of another effect or of another stream replaces", async () => {
      const store = await open();
      for (const check of [
        CHECK_OF_BOOKS,
        checkOutOfTime("sell-books", "effect-2", 70),
        checkOutOfTime("sell-maps", "effect-2", 80),
      ]) {
        await noteIn(store, check);
        expect((await factsIn(store)).check).toStrictEqual(check);
      }
      await store.close();
    });

    it("keeps the first instant of a round that is noted again", async () => {
      const store = await open();
      await noteIn(store, CHECK_OF_BOOKS);
      await noteIn(store, { ...CHECK_OF_BOOKS, at: atMs(500) });
      expect((await factsIn(store)).check).toStrictEqual(CHECK_OF_BOOKS);
      await store.close();
    });

    it("leaves each of the two as it was when the other is written, whichever came first", async () => {
      const placesFirst = await open();
      await keepIn(placesFirst, FOUR_OPEN);
      await noteIn(placesFirst, CHECK_OF_BOOKS);
      expect(await factsIn(placesFirst)).toStrictEqual({ places: FOUR_OPEN, check: CHECK_OF_BOOKS });
      await keepIn(placesFirst, TWO_OPEN_NEVER_MOVED);
      expect(await factsIn(placesFirst)).toStrictEqual({
        places: TWO_OPEN_NEVER_MOVED,
        check: CHECK_OF_BOOKS,
      });
      await placesFirst.close();

      const checkFirst = await open();
      await noteIn(checkFirst, CHECK_OF_BOOKS);
      expect(await factsIn(checkFirst)).toStrictEqual({ places: undefined, check: CHECK_OF_BOOKS });
      await keepIn(checkFirst, FOUR_OPEN);
      expect(await factsIn(checkFirst)).toStrictEqual({ places: FOUR_OPEN, check: CHECK_OF_BOOKS });
      await checkFirst.close();
    });

    it("answers nothing for places that cannot be read, still gives the check, and takes the next places", async () => {
      const store = await open();
      await noteIn(store, CHECK_OF_BOOKS);
      await keepIn(store, NO_PLACE_OPEN);
      expect(await factsIn(store)).toEqual({ places: undefined, check: CHECK_OF_BOOKS });
      await keepIn(store, FOUR_OPEN);
      expect(await factsIn(store)).toEqual({ places: FOUR_OPEN, check: CHECK_OF_BOOKS });
      await store.close();
    });

    it("changes neither in a transaction that fails after it wrote both", async () => {
      const store = await open();
      const cut = new Error("The process died after both were written.");
      const writeBothAndFail = () =>
        store.transaction(async (tx) => {
          const check = checkOutOfTime("sell-maps", "effect-9", 95);
          await tx.keepPlaces(TWO_OPEN_NEVER_MOVED);
          await tx.noteCheckOutOfTime(check);
          expect(await tx.keptPlaces()).toEqual(TWO_OPEN_NEVER_MOVED);
          expect(await tx.lastCheckOutOfTime()).toEqual(check);
          throw cut;
        });
      await expect(writeBothAndFail()).rejects.toThrow(cut);
      expect(await factsIn(store)).toEqual({ places: undefined, check: undefined });

      await keepIn(store, FOUR_OPEN);
      await noteIn(store, CHECK_OF_BOOKS);
      await expect(writeBothAndFail()).rejects.toThrow(cut);
      expect(await factsIn(store)).toEqual({ places: FOUR_OPEN, check: CHECK_OF_BOOKS });
      await store.close();
    });

    it("finds both after a process starts again, and still knows the round that was noted", async () => {
      const before = await open();
      await keepIn(before, FOUR_OPEN);
      await noteIn(before, CHECK_OF_BOOKS);

      const store = await again(before);
      expect(await factsIn(store)).toStrictEqual({ places: FOUR_OPEN, check: CHECK_OF_BOOKS });
      await noteIn(store, { ...CHECK_OF_BOOKS, at: atMs(500) });
      expect(await factsIn(store)).toStrictEqual({ places: FOUR_OPEN, check: CHECK_OF_BOOKS });
      await store.close();
    });
  });
}
