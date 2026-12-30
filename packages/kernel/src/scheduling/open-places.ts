import { z } from "zod";
import { SummarySchema } from "../plan/plan.ts";
import { type Instant, InstantSchema } from "../shared/instant.ts";
import { MS_PER_MINUTE } from "../shared/units.ts";

export const LONGEST_GAP_BETWEEN_READINGS_MS = 3 * MS_PER_MINUTE;

export const CHECK_OUT_OF_TIME_COUNTS_FOR_MS = 30 * MS_PER_MINUTE;

const FEWEST_OPEN_PLACES = 1;

const KINDS_OF_READING = ["suffers", "loaded", "fits", "unread"] as const;

type KindOfReading = (typeof KINDS_OF_READING)[number];

export const MachineReadingSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("read"),
      loadPerProcessor: z.number().nonnegative(),
      freeBytes: z.number().int().nonnegative(),
    })
    .readonly(),
  z.object({ kind: z.literal("unread"), why: SummarySchema }).readonly(),
]);
export type MachineReading = z.infer<typeof MachineReadingSchema>;

export const KeptPlacesSchema = z
  .object({
    open: z.number().int().min(FEWEST_OPEN_PLACES),
    lastReading: z.object({ at: InstantSchema, reading: MachineReadingSchema }).readonly(),
    agreement: z.object({ on: z.enum(KINDS_OF_READING), since: InstantSchema }).readonly(),
    movedAt: InstantSchema.optional(),
  })
  .readonly();
export type KeptPlaces = z.infer<typeof KeptPlacesSchema>;

export type BoundsOfPlaces = { readonly lowest: number; readonly highest: number };

export type LimitsOfMachine = {
  readonly maxLoadPerProcessor: number;
  readonly minFreeBytes: number;
  readonly agreeForMs: number;
};

export type ConditionsOfPlaces = {
  readonly bounds: BoundsOfPlaces;
  readonly limits: LimitsOfMachine;
  readonly lastCheckOutOfTimeAt: Instant | undefined;
  readonly doesStreamWait: boolean;
};

export type WhatHoldsPlacesDown =
  | { readonly kind: "nothing" }
  | { readonly kind: "no_reading" }
  | { readonly kind: "unread"; readonly why: string }
  | { readonly kind: "memory"; readonly freeBytes: number; readonly minFreeBytes: number }
  | { readonly kind: "load_alone"; readonly loadPerProcessor: number; readonly maxLoadPerProcessor: number }
  | {
      readonly kind: "load_with_check_out_of_time";
      readonly loadPerProcessor: number;
      readonly maxLoadPerProcessor: number;
      readonly checkOutOfTimeAt: Instant;
    }
  | { readonly kind: "fits_too_short"; readonly fitsForMs: number; readonly neededMs: number }
  | { readonly kind: "no_stream_waits" };

function bringWithinBounds(places: number, { lowest, highest }: BoundsOfPlaces): number {
  return Math.max(lowest, Math.min(places, highest));
}

export function countOpenPlaces(kept: KeptPlaces | undefined, bounds: BoundsOfPlaces): number {
  return bringWithinBounds(kept?.open ?? bounds.lowest, bounds);
}

function isCheckOutOfTimeCounted(
  checkAt: Instant | undefined,
  movedAt: Instant | undefined,
  now: Instant,
): boolean {
  if (checkAt === undefined || checkAt > now) return false;
  if (movedAt !== undefined && checkAt <= movedAt) return false;
  return now - checkAt <= CHECK_OUT_OF_TIME_COUNTS_FOR_MS;
}

function judgeMachineReading(
  reading: MachineReading,
  now: Instant,
  { limits, lastCheckOutOfTimeAt }: ConditionsOfPlaces,
  movedAt: Instant | undefined,
): KindOfReading {
  if (reading.kind === "unread") return "unread";
  if (reading.freeBytes < limits.minFreeBytes) return "suffers";
  if (reading.loadPerProcessor <= limits.maxLoadPerProcessor) return "fits";
  return isCheckOutOfTimeCounted(lastCheckOutOfTimeAt, movedAt, now) ? "suffers" : "loaded";
}

function canReadingContinueAgreement(kept: KeptPlaces, on: KindOfReading, now: Instant): boolean {
  const gap = now - kept.lastReading.at;
  return kept.agreement.on === on && gap >= 0 && gap <= LONGEST_GAP_BETWEEN_READINGS_MS;
}

function movePlacesByAgreement(
  places: number,
  agreement: KeptPlaces["agreement"],
  now: Instant,
  { bounds, limits, doesStreamWait }: ConditionsOfPlaces,
): number {
  if (agreement.on === "unread") return bounds.lowest;
  const agreedForMs = now - agreement.since;
  if (agreedForMs === 0 || agreedForMs < limits.agreeForMs) return places;
  if (agreement.on === "suffers") return bringWithinBounds(places - 1, bounds);
  return agreement.on === "fits" && doesStreamWait ? bringWithinBounds(places + 1, bounds) : places;
}

export function keepPlacesAfterReading(
  kept: KeptPlaces | undefined,
  reading: MachineReading,
  now: Instant,
  conditions: ConditionsOfPlaces,
): KeptPlaces {
  const places = countOpenPlaces(kept, conditions.bounds);
  const on = judgeMachineReading(reading, now, conditions, kept?.movedAt);
  const isContinued = kept?.open === places && canReadingContinueAgreement(kept, on, now);
  const agreement = { on, since: isContinued ? kept.agreement.since : now };
  const open = movePlacesByAgreement(places, agreement, now, conditions);
  const lastReading = { at: now, reading };
  if (kept === undefined || kept.open === open) {
    return { open, lastReading, agreement, movedAt: kept?.movedAt };
  }
  return { open, lastReading, agreement: { on, since: now }, movedAt: now };
}

export function findWhatHoldsPlacesDown(
  kept: KeptPlaces | undefined,
  { bounds, limits, lastCheckOutOfTimeAt, doesStreamWait }: ConditionsOfPlaces,
): WhatHoldsPlacesDown {
  if (countOpenPlaces(kept, bounds) === bounds.highest) return { kind: "nothing" };
  if (kept === undefined) return { kind: "no_reading" };
  const { agreement, lastReading } = kept;
  const { reading } = lastReading;
  if (reading.kind === "unread") return { kind: "unread", why: reading.why };
  const { freeBytes, loadPerProcessor } = reading;
  const { minFreeBytes, maxLoadPerProcessor, agreeForMs } = limits;
  if (freeBytes < minFreeBytes) return { kind: "memory", freeBytes, minFreeBytes };
  if (loadPerProcessor > maxLoadPerProcessor) {
    return agreement.on === "suffers" && lastCheckOutOfTimeAt !== undefined
      ? {
          kind: "load_with_check_out_of_time",
          loadPerProcessor,
          maxLoadPerProcessor,
          checkOutOfTimeAt: lastCheckOutOfTimeAt,
        }
      : { kind: "load_alone", loadPerProcessor, maxLoadPerProcessor };
  }
  const fitsForMs = agreement.on === "fits" ? lastReading.at - agreement.since : 0;
  if (doesStreamWait || fitsForMs < agreeForMs) {
    return { kind: "fits_too_short", fitsForMs, neededMs: agreeForMs };
  }
  return { kind: "no_stream_waits" };
}
