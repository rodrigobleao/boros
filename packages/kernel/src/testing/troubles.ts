import * as fc from "fast-check";
import { InstantSchema } from "../shared/instant.ts";
import type { KeptTrouble } from "../troubles/kept.ts";

export const troubleAbout = fc.constantFrom("the map of shop", "the inbox of shop", "the work of this boros");

export const troubleWords = fc.constantFrom("The forge is away.", "The secret expired.", "No disk.", "");

export const telling = fc.array(troubleWords, { maxLength: 5 });

export const keptTrouble: fc.Arbitrary<KeptTrouble> = fc
  .record({ about: troubleAbout, words: troubleWords, firstTold: fc.nat(), since: fc.nat() })
  .map(({ about, words, firstTold, since }) => ({
    about,
    words,
    firstTold: InstantSchema.parse(firstTold),
    lastTold: InstantSchema.parse(firstTold + since),
  }));

export const keptTroubles = fc.uniqueArray(keptTrouble, {
  maxLength: 8,
  selector: ({ about, words }) => `${about}\n${words}`,
});
