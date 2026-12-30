import { describe, expect, it } from "vitest";
import { InstantSchema } from "../../shared/instant.ts";
import {
  type ConditionsOfPlaces,
  findWhatHoldsPlacesDown,
  type KeptPlaces,
  KeptPlacesSchema,
  type MachineReading,
  type WhatHoldsPlacesDown,
} from "../open-places.ts";

const NOW_MS = 9_000_000;
const NOW = InstantSchema.parse(NOW_MS);
const CHECK_AT = InstantSchema.parse(NOW_MS - 1_000);
const CONDITIONS: ConditionsOfPlaces = {
  bounds: { lowest: 2, highest: 6 },
  limits: { maxLoadPerProcessor: 1.5, minFreeBytes: 4_000, agreeForMs: 300_000 },
  lastCheckOutOfTimeAt: undefined,
  doesStreamWait: true,
};
const FITS: MachineReading = { kind: "read", loadPerProcessor: 1.5, freeBytes: 4_000 };
const LOADED: MachineReading = { kind: "read", loadPerProcessor: 1.6, freeBytes: 4_000 };
const SHORT_OF_MEMORY: MachineReading = { kind: "read", loadPerProcessor: 1.6, freeBytes: 3_999 };
const UNREAD: MachineReading = { kind: "unread", why: "no such program" };

const keptOn = (
  on: KeptPlaces["agreement"]["on"],
  reading: MachineReading,
  agreedForMs = 0,
  open = 4,
): KeptPlaces => ({
  open,
  lastReading: { at: NOW, reading },
  agreement: { on, since: InstantSchema.parse(NOW_MS - agreedForMs) },
});

const LOAD_ALONE = { kind: "load_alone", loadPerProcessor: 1.6, maxLoadPerProcessor: 1.5 } as const;

describe("what holds the number of open places down", () => {
  it.each<[string, KeptPlaces | undefined, Partial<ConditionsOfPlaces>, WhatHoldsPlacesDown]>([
    ["nothing at the highest", keptOn("suffers", SHORT_OF_MEMORY, 0, 6), {}, { kind: "nothing" }],
    ["nothing over the highest", keptOn("fits", FITS, 0, 9), {}, { kind: "nothing" }],
    ["nothing with equal bounds", undefined, { bounds: { lowest: 3, highest: 3 } }, { kind: "nothing" }],
    ["no reading yet", undefined, {}, { kind: "no_reading" }],
    ["a machine not read", keptOn("unread", UNREAD), {}, { kind: "unread", why: "no such program" }],
    [
      "memory, also with the load over its limit",
      keptOn("suffers", SHORT_OF_MEMORY),
      { lastCheckOutOfTimeAt: CHECK_AT },
      { kind: "memory", freeBytes: 3_999, minFreeBytes: 4_000 },
    ],
    ["load alone", keptOn("loaded", LOADED), {}, LOAD_ALONE],
    [
      "load alone when the last check out of time does not count",
      keptOn("loaded", LOADED),
      { lastCheckOutOfTimeAt: CHECK_AT },
      LOAD_ALONE,
    ],
    ["load alone when memory was short by an older limit", keptOn("suffers", LOADED), {}, LOAD_ALONE],
    [
      "load with a check out of time",
      keptOn("suffers", LOADED),
      { lastCheckOutOfTimeAt: CHECK_AT },
      { ...LOAD_ALONE, kind: "load_with_check_out_of_time", checkOutOfTimeAt: CHECK_AT },
    ],
    [
      "readings that fit for too short a time",
      keptOn("fits", FITS, 299_999),
      { doesStreamWait: false },
      { kind: "fits_too_short", fitsForMs: 299_999, neededMs: 300_000 },
    ],
    [
      "readings that fit only by the limits of now",
      keptOn("loaded", FITS, 300_000),
      { doesStreamWait: false },
      { kind: "fits_too_short", fitsForMs: 0, neededMs: 300_000 },
    ],
    [
      "no stream that waits, once readings fit for the agreed time",
      keptOn("fits", FITS, 300_000),
      { doesStreamWait: false },
      { kind: "no_stream_waits" },
    ],
    [
      "the next reading, for a stream that waits since the last one",
      keptOn("fits", FITS, 300_000),
      {},
      { kind: "fits_too_short", fitsForMs: 300_000, neededMs: 300_000 },
    ],
  ])("is %s", (_, kept, given, held) => {
    expect(findWhatHoldsPlacesDown(kept, { ...CONDITIONS, ...given })).toEqual(held);
  });
});

describe("what is kept of the places", () => {
  const kept = { ...keptOn("fits", FITS), movedAt: NOW };

  it("is read back as it was written, with and without a move", () => {
    for (const each of [
      kept,
      keptOn("unread", UNREAD),
      keptOn("suffers", LOADED),
      keptOn("loaded", LOADED),
    ]) {
      expect(KeptPlacesSchema.parse(JSON.parse(JSON.stringify(each)))).toEqual(each);
    }
    const atZero = { ...FITS, loadPerProcessor: 0, freeBytes: 0 };
    expect(KeptPlacesSchema.safeParse({ ...keptOn("fits", atZero), open: 1 }).success).toBe(true);
  });

  it.each([
    ["no place open", { ...kept, open: 0 }],
    ["a part of a place", { ...kept, open: 2.5 }],
    [
      "a load under zero",
      { ...kept, lastReading: { at: NOW, reading: { ...FITS, loadPerProcessor: -0.1 } } },
    ],
    ["free bytes under zero", { ...kept, lastReading: { at: NOW, reading: { ...FITS, freeBytes: -1 } } }],
    ["a part of a byte", { ...kept, lastReading: { at: NOW, reading: { ...FITS, freeBytes: 0.5 } } }],
    ["an unread machine and no reason", { ...kept, lastReading: { at: NOW, reading: { kind: "unread" } } }],
    ["a kind that no reading has", { ...kept, agreement: { on: "idle", since: NOW } }],
    ["no last reading", { ...kept, lastReading: undefined }],
    ["a move at no instant", { ...kept, movedAt: -1 }],
  ])("is refused with %s", (_, wrong) => {
    expect(KeptPlacesSchema.safeParse(wrong).success).toBe(false);
  });
});
