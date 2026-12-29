import { InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { OpenTrouble, WordsOfTrouble } from "../log/open-troubles.ts";
import { type SubjectOfTrouble, subjectThatEnded, subjectThatMayWorkAgain } from "../log/troubles.ts";
import type { Awaitable, WorkStore } from "../ports.ts";

const DISK = subjectThatMayWorkAgain("the disk");
const ISSUES = subjectThatMayWorkAgain("the issues of the project shop");
const NOTICE = subjectThatEnded("the effect effect-1");
const MOST_KEPT = 50;

const saidSince = (words: string, ms: number): WordsOfTrouble => ({
  words,
  since: InstantSchema.parse(ms),
});
const openOf = (subject: SubjectOfTrouble, words: string, ms: number): OpenTrouble => ({
  ...subject,
  ...saidSince(words, ms),
});
const replaceIn = (store: WorkStore, subject: SubjectOfTrouble, ...wrong: WordsOfTrouble[]) =>
  store.transaction((tx) => tx.replaceOpenTroubles(subject, wrong));
const dropIn = (store: WorkStore) => store.transaction((tx) => tx.dropOpenTroubles());
const openIn = (store: WorkStore) => store.transaction((tx) => tx.openTroubles());

export function describeOpenTroubles(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, as what keeps the troubles that are open`, () => {
    it("has none while nothing was written, however often it is asked", async () => {
      const store = await open();
      expect(await openIn(store)).toEqual([]);
      expect(await openIn(store)).toEqual([]);
      await store.close();
    });

    it("gives the troubles of every thing with their kind, the oldest first, whatever was written first", async () => {
      const store = await open();
      await replaceIn(store, NOTICE, saidSince("The notice was given up.", 7));
      await replaceIn(store, ISSUES, saidSince("The issue 7 has no title.", 9), saidSince("No secret.", 3));
      await replaceIn(store, DISK, saidSince("The disk is short.", 5));

      const oldestFirst = [
        openOf(ISSUES, "No secret.", 3),
        openOf(DISK, "The disk is short.", 5),
        openOf(NOTICE, "The notice was given up.", 7),
        openOf(ISSUES, "The issue 7 has no title.", 9),
      ];
      expect(await openIn(store)).toEqual(oldestFirst);
      expect(await openIn(store)).toEqual(oldestFirst);
      await store.close();
    });

    it("gives the ones of one instant by the name of their thing, and those of a thing as they were told, also when written again", async () => {
      const store = await open();
      const wrong = [saidSince("Second in the alphabet.", 5), saidSince("First in the alphabet.", 5)];
      await replaceIn(store, ISSUES, ...wrong);
      await replaceIn(store, DISK, saidSince("The disk is short.", 5));
      await replaceIn(store, NOTICE, saidSince("The notice was given up.", 5));

      const inOrder = [
        openOf(DISK, "The disk is short.", 5),
        openOf(NOTICE, "The notice was given up.", 5),
        openOf(ISSUES, "Second in the alphabet.", 5),
        openOf(ISSUES, "First in the alphabet.", 5),
      ];
      expect(await openIn(store)).toEqual(inOrder);
      await replaceIn(store, DISK, saidSince("The disk is short.", 5));
      expect(await openIn(store)).toEqual(inOrder);
      await store.close();
    });

    it("replaces all that is open of one thing and nothing of another, the same when asked twice", async () => {
      const store = await open();
      await replaceIn(store, DISK, saidSince("The disk is short.", 5));
      await replaceIn(store, ISSUES, saidSince("No secret.", 3), saidSince("The issue 7 has no title.", 4));
      for (let time = 0; time < 2; time += 1) {
        await replaceIn(store, ISSUES, saidSince("The issue 7 has no title.", 4), saidSince("Away.", 8));
        expect(await openIn(store)).toEqual([
          openOf(ISSUES, "The issue 7 has no title.", 4),
          openOf(DISK, "The disk is short.", 5),
          openOf(ISSUES, "Away.", 8),
        ]);
      }
      await store.close();
    });

    it("ends what is open of one thing when it is replaced with nothing, the same when asked twice or of a thing with none", async () => {
      const store = await open();
      await replaceIn(store, DISK, saidSince("The disk is short.", 5));
      await replaceIn(store, ISSUES, saidSince("No secret.", 3));
      for (const subject of [ISSUES, ISSUES, NOTICE]) {
        await replaceIn(store, subject);
        expect(await openIn(store)).toEqual([openOf(DISK, "The disk is short.", 5)]);
      }
      await store.close();
    });

    it("drops everything, the same when asked twice, and keeps what is written after", async () => {
      const store = await open();
      await replaceIn(store, DISK, saidSince("The disk is short.", 5));
      await replaceIn(store, NOTICE, saidSince("The notice was given up.", 7));
      await dropIn(store);
      expect(await openIn(store)).toEqual([]);
      await dropIn(store);
      expect(await openIn(store)).toEqual([]);

      await replaceIn(store, DISK, saidSince("The disk is short.", 9));
      expect(await openIn(store)).toEqual([openOf(DISK, "The disk is short.", 9)]);
      await store.close();
    });

    it("keeps the newest troubles when there are more than it holds, the same when the oldest is written again", async () => {
      const store = await open();
      const effect = (number: number) => subjectThatEnded(`the effect ${number}`);
      const told = (number: number) => openOf(effect(number), `The notice ${number} was given up.`, number);
      const writeOne = (number: number) =>
        replaceIn(store, effect(number), saidSince(`The notice ${number} was given up.`, number));
      const numbers = Array.from({ length: MOST_KEPT }, (_, index) => index + 1);
      for (const number of numbers) await writeOne(number);
      expect(await openIn(store)).toEqual(numbers.map(told));

      await writeOne(MOST_KEPT + 1);
      const newest = [...numbers.slice(1), MOST_KEPT + 1].map(told);
      expect(await openIn(store)).toEqual(newest);
      await writeOne(1);
      expect(await openIn(store)).toEqual(newest);
      await store.close();
    });

    it("keeps the last that were told of a thing with more wrong at one instant than it holds", async () => {
      const store = await open();
      const words = Array.from({ length: MOST_KEPT + 1 }, (_, index) => `The issue ${index} has no title.`);
      await replaceIn(store, ISSUES, ...words.map((each) => saidSince(each, 5)));
      expect(await openIn(store)).toEqual(words.slice(1).map((each) => openOf(ISSUES, each, 5)));
      await store.close();
    });

    it("changes nothing in a transaction that fails halfway", async () => {
      const store = await open();
      await replaceIn(store, DISK, saidSince("The disk is short.", 5));
      const cut = new Error("The process died after the troubles were written.");
      const failing = store.transaction(async (tx) => {
        await tx.dropOpenTroubles();
        await tx.replaceOpenTroubles(ISSUES, [saidSince("No secret.", 3)]);
        expect(await tx.openTroubles()).toEqual([openOf(ISSUES, "No secret.", 3)]);
        throw cut;
      });
      await expect(failing).rejects.toThrow(cut);
      expect(await openIn(store)).toEqual([openOf(DISK, "The disk is short.", 5)]);
      await store.close();
    });

    it("leaves out a trouble that cannot be read, as one with words longer than a trouble has, and gives the others", async () => {
      const store = await open();
      const longest = "x".repeat(1_000);
      await replaceIn(store, ISSUES, saidSince(`${longest}x`, 3), saidSince(longest, 4));
      await replaceIn(store, DISK, saidSince("The disk is short.", 5));
      expect(await openIn(store)).toEqual([
        openOf(ISSUES, longest, 4),
        openOf(DISK, "The disk is short.", 5),
      ]);
      await store.close();
    });

    it("finds the same troubles after a process starts again, and goes on from them", async () => {
      const before = await open();
      await replaceIn(before, NOTICE, saidSince("The notice was given up.", 7));
      await replaceIn(before, DISK, saidSince("The disk is short.", 5));

      const store = await again(before);
      expect(await openIn(store)).toEqual([
        openOf(DISK, "The disk is short.", 5),
        openOf(NOTICE, "The notice was given up.", 7),
      ]);
      await replaceIn(store, DISK);
      expect(await openIn(store)).toEqual([openOf(NOTICE, "The notice was given up.", 7)]);
      await store.close();
    });
  });
}
