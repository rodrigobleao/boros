import { clipTo } from "./ask-runtime.ts";

/**
 * The room of the text of what boros measured, and how its kinds of fact share it. Left to itself,
 * the kind with the most facts fills the text and the others are never read.
 */

/**
 * How the room of the text is shared among the kinds of fact, in hundredths, so that no kind crowds
 * out another: the ones that tell the most get the most. A kind that does not use its share leaves
 * the rest of it to the kinds after it.
 */
export const SHARE_PERCENT = {
  parked: 15,
  gates: 22,
  reviews: 22,
  rescued: 5,
  long: 8,
  repeated: 8,
  own: 6,
  numbers: 6,
  assumed: 8,
} as const;
const PERCENT = 100;

/** A fact is one line, and short enough for a stream to keep it as what its request rests on. */
export const MAX_FACT_CHARS = 300;

/** How much a fact repeats of what a gate printed, a reviewer found or a run said: its first words. */
const MAX_SAID_CHARS = 160;

/** A count with what it counts, which is one thing or several. */
export function some(count: number, thing: string): string {
  return `${count} ${thing}${count === 1 ? "" : "s"}`;
}

/** A whole fact, on one line and no longer than a fact may be. */
export function fact(text: string): string {
  return clipTo(text.replaceAll(/\s+/g, " ").trim(), MAX_FACT_CHARS);
}

/** The first words of what somebody or something said, on one line, and fewer when a fact has less room. */
export function said(text: string, room = MAX_SAID_CHARS): string {
  return clipTo(text.replaceAll(/\s+/g, " ").trim(), Math.min(room, MAX_SAID_CHARS));
}

/** What starts each fact in the text, so that a proposer copies a fact and not the mark before it. */
export const FACT_MARK = "- ";

/** The facts of one kind, in their order, and the hundredths of the room that are theirs. */
export type Kind = { readonly facts: readonly string[]; readonly percent: number };

/**
 * The facts that fit in the room, kind by kind, each kind from its first fact on. A kind may take
 * its share and what the kinds before it left of theirs. What the text still holds after the last
 * kind goes to the kinds again in their order, so no room is wasted while a kind has more to tell.
 */
export function fitted(kinds: readonly Kind[], room: number): string[][] {
  const taken = kinds.map((kind) => ({ ...kind, kept: 0 }));
  let left = room;
  /** Gives a kind as many of its next facts as so many characters hold, and answers how many it did not use. */
  const take = (kind: (typeof taken)[number], may: number): number => {
    let unused = may;
    for (const next of kind.facts.slice(kind.kept)) {
      const cost = FACT_MARK.length + next.length + 1;
      if (cost > unused) break;
      unused -= cost;
      left -= cost;
      kind.kept += 1;
    }
    return unused;
  };
  let spare = 0;
  for (const kind of taken) spare = take(kind, spare + Math.floor((room * kind.percent) / PERCENT));
  for (const kind of taken) take(kind, left);
  return taken.map((kind) => kind.facts.slice(0, kind.kept));
}
