import { describe, expect, it } from "vitest";
import { InstantSchema } from "../../shared/instant.ts";
import {
  CHECK_OUT_OF_TIME_COUNTS_FOR_MS,
  type ConditionsOfPlaces,
  countOpenPlaces,
  type KeptPlaces,
  keepPlacesAfterReading,
  LONGEST_GAP_BETWEEN_READINGS_MS,
  type MachineReading,
} from "../open-places.ts";

const MINUTE_MS = 60_000;
const AGREE_FOR_MS = 5 * MINUTE_MS;
const START_MS = 1_000 * MINUTE_MS;
const atMs = (sinceStart: number) => InstantSchema.parse(START_MS + sinceStart);
const NOW = atMs(0);

const CONDITIONS: ConditionsOfPlaces = {
  bounds: { lowest: 2, highest: 6 },
  limits: { maxLoadPerProcessor: 1.5, minFreeBytes: 4_000, agreeForMs: AGREE_FOR_MS },
  lastCheckOutOfTimeAt: undefined,
  doesStreamWait: true,
};
const FITS: MachineReading = { kind: "read", loadPerProcessor: 0.5, freeBytes: 9_000 };
const SHORT_OF_MEMORY: MachineReading = { kind: "read", loadPerProcessor: 0.5, freeBytes: 3_999 };
const LOADED: MachineReading = { kind: "read", loadPerProcessor: 1.6, freeBytes: 9_000 };
const UNREAD: MachineReading = { kind: "unread", why: "no such program" };

type Kind = KeptPlaces["agreement"]["on"];

function agreedOn(on: Kind, reading: MachineReading, agreedForMs: number, open = 4): KeptPlaces {
  const lastAt = atMs(-MINUTE_MS);
  return {
    open,
    lastReading: { at: lastAt, reading },
    agreement: { on, since: atMs(-agreedForMs) },
    movedAt: atMs(-100 * MINUTE_MS),
  };
}

const keep = (
  kept: KeptPlaces | undefined,
  reading: MachineReading,
  given: Partial<ConditionsOfPlaces> = {},
  now = NOW,
) => keepPlacesAfterReading(kept, reading, now, { ...CONDITIONS, ...given });

describe("the kind of a reading", () => {
  it.each<[string, MachineReading, number | undefined, Kind]>([
    ["memory exactly at its limit", { ...FITS, freeBytes: 4_000 }, undefined, "fits"],
    ["memory just under its limit", { ...FITS, freeBytes: 3_999 }, undefined, "suffers"],
    ["memory under its limit and load over it", { ...LOADED, freeBytes: 3_999 }, undefined, "suffers"],
    ["load exactly at its limit", { ...FITS, loadPerProcessor: 1.5 }, 0, "fits"],
    ["load over its limit and no check out of time", LOADED, undefined, "loaded"],
    ["load over its limit and a check out of time now", LOADED, 0, "suffers"],
    ["a check out of time as long ago as counts", LOADED, -CHECK_OUT_OF_TIME_COUNTS_FOR_MS, "suffers"],
    ["a check out of time longer ago", LOADED, -CHECK_OUT_OF_TIME_COUNTS_FOR_MS - 1, "loaded"],
    ["a check out of time later than the reading", LOADED, 1, "loaded"],
    ["a check out of time while all is within its limits", FITS, 0, "fits"],
    ["a machine that could not be read", UNREAD, 0, "unread"],
  ])("with %s is what the table says", (_, reading, checkMs, kind) => {
    const lastCheckOutOfTimeAt = checkMs === undefined ? undefined : atMs(checkMs);
    for (const kept of [undefined, agreedOn("loaded", LOADED, MINUTE_MS)]) {
      expect(keep(kept, reading, { lastCheckOutOfTimeAt }).agreement.on).toBe(kind);
    }
  });

  it.each<[number, Kind]>([
    [-1, "loaded"],
    [0, "loaded"],
    [1, "suffers"],
  ])("counts a check that ran out of time %i ms after the last move only when it is later", (after, kind) => {
    const movedAt = atMs(-10 * MINUTE_MS);
    const kept = { ...agreedOn("fits", FITS, MINUTE_MS), movedAt };
    const lastCheckOutOfTimeAt = InstantSchema.parse(movedAt + after);
    expect(keep(kept, LOADED, { lastCheckOutOfTimeAt }).agreement.on).toBe(kind);
  });

  it("counts half an hour for a check and three minutes for a gap", () => {
    expect(CHECK_OUT_OF_TIME_COUNTS_FOR_MS).toBe(1_800_000);
    expect(LONGEST_GAP_BETWEEN_READINGS_MS).toBe(180_000);
  });
});

describe("the number of open places", () => {
  it.each<[string, Kind, MachineReading, number]>([
    ["falls by one", "suffers", SHORT_OF_MEMORY, 3],
    ["rises by one", "fits", FITS, 5],
  ])(
    "%s exactly at the end of the agreed time, not before, and the count starts anew",
    (_, on, reading, open) => {
      const before = agreedOn(on, reading, AGREE_FOR_MS - 1);
      expect(keep(before, reading)).toEqual({
        ...before,
        lastReading: { at: NOW, reading },
      });
      expect(keep(agreedOn(on, reading, AGREE_FOR_MS), reading)).toEqual({
        open,
        lastReading: { at: NOW, reading },
        agreement: { on, since: NOW },
        movedAt: NOW,
      });
    },
  );

  it("stays while the load alone is over its limit, however long", () => {
    expect(keep(agreedOn("loaded", LOADED, 50 * AGREE_FOR_MS), LOADED).open).toBe(4);
  });

  it("does not rise while no stream waits, and rises at the first reading after one does", () => {
    const quiet = keep(agreedOn("fits", FITS, AGREE_FOR_MS), FITS, { doesStreamWait: false });
    expect(quiet).toMatchObject({ open: 4, agreement: { since: atMs(-AGREE_FOR_MS) } });
    expect(keep(quiet, FITS, {}, atMs(MINUTE_MS)).open).toBe(5);
  });

  it("falls also while no stream waits", () => {
    const kept = agreedOn("suffers", SHORT_OF_MEMORY, AGREE_FOR_MS);
    expect(keep(kept, SHORT_OF_MEMORY, { doesStreamWait: false }).open).toBe(3);
  });

  it("starts the count again at a reading of another kind", () => {
    const kept = keep(agreedOn("fits", FITS, AGREE_FOR_MS), LOADED);
    expect(kept).toMatchObject({ open: 4, agreement: { on: "loaded", since: NOW } });
    const back = keep(kept, FITS, {}, atMs(MINUTE_MS));
    expect(back).toMatchObject({ open: 4, agreement: { on: "fits", since: atMs(MINUTE_MS) } });
  });

  it.each([
    ["goes on over the longest gap", LONGEST_GAP_BETWEEN_READINGS_MS, 5],
    ["starts again after a longer gap", LONGEST_GAP_BETWEEN_READINGS_MS + 1, 4],
    ["goes on at the same instant", 0, 5],
    ["starts again when the clock went back", -1, 4],
  ])("has a count that %s", (_, gapMs, open) => {
    const kept: KeptPlaces = {
      ...agreedOn("fits", FITS, 2 * AGREE_FOR_MS),
      lastReading: { at: atMs(-gapMs), reading: FITS },
    };
    const next = keep(kept, FITS);
    expect(next.open).toBe(open);
    expect(next.agreement.since).toBe(NOW);
  });

  it("does not move on one reading, also when that reading is given twice or no time has to agree", () => {
    const limits = { ...CONDITIONS.limits, agreeForMs: 0 };
    const first = keep(agreedOn("loaded", LOADED, MINUTE_MS), FITS, { limits });
    expect(first.open).toBe(4);
    expect(keep(first, FITS, { limits })).toEqual(first);
    expect(keep(first, FITS, { limits }, atMs(1)).open).toBe(5);
  });

  it("falls by one place for one check that ran out of time, however long the load stays", () => {
    const lastCheckOutOfTimeAt = atMs(-1);
    let kept = agreedOn("suffers", LOADED, AGREE_FOR_MS);
    for (let minute = 0; minute < 25; minute += 1) {
      kept = keep(kept, LOADED, { lastCheckOutOfTimeAt }, atMs(minute * MINUTE_MS));
      expect(kept.open).toBe(3);
    }
  });

  it("is the lowest at once when the machine cannot be read, and climbs from there by one once readings fit", () => {
    let kept = keep(agreedOn("fits", FITS, MINUTE_MS, 6), UNREAD);
    expect(kept).toEqual({
      open: 2,
      lastReading: { at: NOW, reading: UNREAD },
      agreement: { on: "unread", since: NOW },
      movedAt: NOW,
    });
    const seen: number[] = [];
    for (let minute = 1; minute <= 11; minute += 1) {
      kept = keep(kept, FITS, {}, atMs(minute * MINUTE_MS));
      seen.push(kept.open);
    }
    expect(seen).toEqual([2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 4]);
  });

  it("is the lowest when nothing is kept, which is no move", () => {
    for (const reading of [FITS, SHORT_OF_MEMORY, LOADED, UNREAD]) {
      const first = keep(undefined, reading);
      expect(first.open).toBe(2);
      expect(first.movedAt).toBeUndefined();
      expect(first.lastReading).toEqual({ at: NOW, reading });
    }
    expect(countOpenPlaces(undefined, CONDITIONS.bounds)).toBe(2);
  });

  it("goes past neither bound", () => {
    expect(keep(agreedOn("fits", FITS, AGREE_FOR_MS, 6), FITS).open).toBe(6);
    expect(keep(agreedOn("suffers", SHORT_OF_MEMORY, AGREE_FOR_MS, 2), SHORT_OF_MEMORY).open).toBe(2);
  });

  it.each([
    ["the highest when it was over it", 9, 6],
    ["the lowest when it was under it", 1, 2],
    ["itself when it is within them", 4, 4],
  ])("is brought to %s, also before the first reading", (_, was, open) => {
    expect(countOpenPlaces(agreedOn("fits", FITS, 0, was), CONDITIONS.bounds)).toBe(open);
  });

  it("does not move again at the reading that brings it within changed bounds, and counts anew from it", () => {
    const over = keep(agreedOn("suffers", SHORT_OF_MEMORY, AGREE_FOR_MS, 9), SHORT_OF_MEMORY);
    expect(over).toMatchObject({ open: 6, movedAt: NOW, agreement: { on: "suffers", since: NOW } });
    const under = keep(agreedOn("fits", FITS, AGREE_FOR_MS, 1), FITS);
    expect(under).toMatchObject({ open: 2, movedAt: NOW, agreement: { on: "fits", since: NOW } });
  });

  it("is the one number of equal bounds, whatever the reading", () => {
    const bounds = { lowest: 3, highest: 3 };
    for (const [on, reading] of [
      ["fits", FITS],
      ["suffers", SHORT_OF_MEMORY],
      ["loaded", LOADED],
      ["unread", UNREAD],
    ] as const) {
      expect(keep(undefined, reading, { bounds }).open).toBe(3);
      for (const was of [1, 3, 9]) {
        expect(keep(agreedOn(on, reading, AGREE_FOR_MS, was), reading, { bounds }).open).toBe(3);
      }
    }
  });
});
