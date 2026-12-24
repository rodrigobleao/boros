import * as fc from "fast-check";
import { InstantSchema } from "../shared/instant.ts";
import type { KeptTrouble } from "../troubles/kept.ts";

/**
 * Generators of troubles. The names and the words come from short lists, so that a telling often
 * names a thing that has troubles kept, and often tells again words that were kept.
 */

export const troubleAbout = fc.constantFrom("the map of shop", "the inbox of shop", "the work of this boros");

export const troubleWords = fc.constantFrom("The forge is away.", "The secret expired.", "No disk.", "");

/** What is wrong with one thing at one pass: sometimes nothing, sometimes the same words twice. */
export const telling = fc.array(troubleWords, { maxLength: 5 });

/** A trouble as it may be kept: told first no later than last. */
export const keptTrouble: fc.Arbitrary<KeptTrouble> = fc
  .record({ about: troubleAbout, words: troubleWords, firstTold: fc.nat(), since: fc.nat() })
  .map(({ about, words, firstTold, since }) => ({
    about,
    words,
    firstTold: InstantSchema.parse(firstTold),
    lastTold: InstantSchema.parse(firstTold + since),
  }));

/** What may be kept: each trouble of a thing once. */
export const keptTroubles = fc.uniqueArray(keptTrouble, {
  maxLength: 8,
  selector: ({ about, words }) => `${about}\n${words}`,
});
