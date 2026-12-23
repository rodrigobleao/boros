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

export function sequentialIds(prefix = "id"): IdSource {
  let last = 0;
  return { next: () => `${prefix}-${++last}` };
}
