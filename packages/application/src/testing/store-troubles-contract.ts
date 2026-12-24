import { InstantSchema, type KeptTrouble } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Awaitable, WorkStore } from "../ports.ts";

const MAP = "the map of shop";
const INBOX = "the inbox of shop";

function trouble(about: string, words: string, firstTold: number, lastTold = firstTold): KeptTrouble {
  return {
    about,
    words,
    firstTold: InstantSchema.parse(firstTold),
    lastTold: InstantSchema.parse(lastTold),
  };
}

const troublesIn = (store: WorkStore) => store.transaction((tx) => tx.troubles());
const keep = (store: WorkStore, about: string, troubles: readonly KeptTrouble[]) =>
  store.transaction((tx) => tx.keepTroubles(about, troubles));
const forget = (store: WorkStore, before: number) =>
  store.transaction((tx) => tx.forgetTroubles(InstantSchema.parse(before)));

/**
 * What the troubles that are open rely on from the store. It is part of the suite of the store:
 * `describeWorkStore` runs it for every implementation.
 */
export function describeTroublesInStore(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, as the keeper of the troubles that are open`, () => {
    it("keeps no trouble while none was kept", async () => {
      const store = await open();
      expect(await troublesIn(store)).toEqual([]);
      await store.close();
    });

    it("gives the troubles the one told first first, then by what they are about and their words", async () => {
      const store = await open();
      await keep(store, MAP, [
        trouble(MAP, "No network.", 30),
        trouble(MAP, "No disk.", 30),
        trouble(MAP, "A secret expired.", 10, 40),
      ]);
      await keep(store, INBOX, [trouble(INBOX, "The forge is away.", 20), trouble(INBOX, "No disk.", 30)]);
      expect(await troublesIn(store)).toEqual([
        trouble(MAP, "A secret expired.", 10, 40),
        trouble(INBOX, "The forge is away.", 20),
        trouble(INBOX, "No disk.", 30),
        trouble(MAP, "No disk.", 30),
        trouble(MAP, "No network.", 30),
      ]);
      await store.close();
    });

    it("orders the texts by their code points, whatever characters a program or a forge wrote", async () => {
      const store = await open();
      // An emoji is written in two halves that are each less than a halfwidth stop, and comes after it.
      const texts = [
        "No",
        "No disk.",
        "No \u00e9l\u00e9ment",
        "No \uff61",
        "No \u{1f600}",
        "\uff61",
        "\u{1f600}",
      ];
      const inOrder = ["\uff61", "\u{1f600}"].flatMap((about) =>
        texts.map((words) => trouble(about, words, 5)),
      );
      for (const about of ["\u{1f600}", "\uff61"]) {
        const own = inOrder.filter((each) => each.about === about);
        await keep(store, about, [...own.slice(3), ...own.slice(0, 3)].reverse());
      }
      expect(await troublesIn(store)).toEqual(inOrder);
      await store.close();
    });

    it("still has the troubles it kept when a process starts again", async () => {
      const first = await open();
      await keep(first, MAP, [trouble(MAP, "No disk.", 10, 20)]);
      await keep(first, INBOX, [trouble(INBOX, "The forge is away.", 15)]);
      const store = await again(first);
      expect(await troublesIn(store)).toEqual([
        trouble(MAP, "No disk.", 10, 20),
        trouble(INBOX, "The forge is away.", 15),
      ]);
      await store.close();
    });

    it("keeps the troubles of one thing in place of those it had, and leaves those of every other", async () => {
      const store = await open();
      await keep(store, MAP, [trouble(MAP, "No disk.", 10), trouble(MAP, "No network.", 11)]);
      await keep(store, INBOX, [trouble(INBOX, "The forge is away.", 12)]);
      await keep(store, MAP, [trouble(MAP, "No disk.", 10, 20), trouble(MAP, "No memory.", 20)]);
      expect(await troublesIn(store)).toEqual([
        trouble(MAP, "No disk.", 10, 20),
        trouble(INBOX, "The forge is away.", 12),
        trouble(MAP, "No memory.", 20),
      ]);
      await keep(store, MAP, []);
      expect(await troublesIn(store)).toEqual([trouble(INBOX, "The forge is away.", 12)]);
      await store.close();
    });

    it("keeps the same words given twice for one thing once, as they were last given", async () => {
      const store = await open();
      await keep(store, MAP, [trouble(MAP, "No disk.", 10), trouble(MAP, "No disk.", 15, 20)]);
      expect(await troublesIn(store)).toEqual([trouble(MAP, "No disk.", 15, 20)]);
      await store.close();
    });

    it("refuses a trouble about anything but the thing whose troubles it keeps, and keeps nothing of it", async () => {
      const store = await open();
      await keep(store, MAP, [trouble(MAP, "No disk.", 10)]);
      const stray = keep(store, MAP, [trouble(MAP, "No network.", 20), trouble(INBOX, "No disk.", 20)]);
      await expect(stray).rejects.toThrow(`A trouble about ${INBOX} is not one about ${MAP}.`);
      expect(await troublesIn(store)).toEqual([trouble(MAP, "No disk.", 10)]);
      await store.close();
    });

    it("forgets only the troubles last told before the instant, whatever they are about", async () => {
      const store = await open();
      await keep(store, MAP, [trouble(MAP, "No disk.", 5, 19), trouble(MAP, "No network.", 5, 20)]);
      await keep(store, INBOX, [
        trouble(INBOX, "The forge is away.", 1, 10),
        trouble(INBOX, "No disk.", 1, 30),
      ]);
      await forget(store, 20);
      expect(await troublesIn(store)).toEqual([
        trouble(INBOX, "No disk.", 1, 30),
        trouble(MAP, "No network.", 5, 20),
      ]);
      await store.close();
    });

    it("leaves the same troubles when an operation is repeated, as after a crash", async () => {
      const store = await open();
      const map = [trouble(MAP, "No disk.", 5, 19), trouble(MAP, "No network.", 6, 25)];
      await keep(store, INBOX, [trouble(INBOX, "The forge is away.", 1, 10)]);
      await keep(store, MAP, map);
      const kept = await troublesIn(store);
      await keep(store, MAP, map);
      expect(await troublesIn(store)).toEqual(kept);
      await forget(store, 20);
      const left = await troublesIn(store);
      expect(left).toEqual([trouble(MAP, "No network.", 6, 25)]);
      await forget(store, 20);
      expect(await troublesIn(store)).toEqual(left);
      await keep(store, MAP, []);
      await keep(store, MAP, []);
      expect(await troublesIn(store)).toEqual([]);
      await store.close();
    });
  });
}
