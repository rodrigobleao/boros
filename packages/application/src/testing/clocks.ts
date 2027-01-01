import { InstantSchema } from "@boros/kernel";
import type { Clock, IdSource } from "../ports.ts";

/** A clock that advances one millisecond each time it is read, so every reading is different and repeatable. */
export function tickingClock(startMs = 1_000): Clock {
  let nowMs = startMs;
  return { now: () => InstantSchema.parse(nowMs++) };
}

/** A clock that a test moves by hand. */
export type HandClock = Clock & { advance: (ms: number) => void };

/** A clock that a test moves by hand, for what depends on how much time went by. */
export function handClock(startMs = 1_000): HandClock {
  let nowMs = startMs;
  return {
    now: () => InstantSchema.parse(nowMs),
    advance: (ms) => {
      nowMs += ms;
    },
  };
}

/**
 * The id of each text that was asked about, for every source of the process: a process that starts
 * again over the same store finds the same id, as with a digest. Numbered, so two texts never meet.
 */
const derived = new Map<string, string>();

function derivedOf(text: string): string {
  const known = derived.get(text) ?? `derived-${derived.size}`;
  derived.set(text, known);
  return known;
}

/** Ids that count up from a prefix, and the id of a text, which is the same whatever the prefix. */
export function sequentialIds(prefix = "id"): IdSource {
  let last = 0;
  return { next: () => `${prefix}-${++last}`, of: derivedOf };
}

export function derivedIdsOfLength(chars: number): IdSource {
  const places = new Map<string, number>();
  const of = (text: string) => {
    const place = places.get(text) ?? places.size;
    places.set(text, place);
    return `${place}`.padEnd(chars, "x");
  };
  return { ...sequentialIds(), of };
}
