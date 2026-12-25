import { isFreeMemoryLimited, isLoadLimited } from "../policy/places.ts";
import type { Policy } from "../policy/policy.ts";

export type MachineMeasures = { readonly load: number; readonly freeMemoryMegabytes: number };

export type MachineReading =
  | { readonly kind: "unwatched" }
  | ({ readonly kind: "under" } & MachineMeasures)
  | {
      readonly kind: "over";
      readonly passed: "load" | "free-memory";
      readonly found: number;
      readonly limit: number;
    }
  | { readonly kind: "unread"; readonly why: string };

export type PlacesOpen = { readonly open: number; readonly why: MachineReading };

export function isMachineWatched({ places }: Pick<Policy, "places">): boolean {
  return isLoadLimited(places) || isFreeMemoryLimited(places);
}

export function compareMachineWithLimits(
  { load, freeMemoryMegabytes }: MachineMeasures,
  { places }: Pick<Policy, "places">,
): MachineReading {
  const { loadLimit, freeMemoryFloorMegabytes } = places;
  if (!isMachineWatched({ places })) return { kind: "unwatched" };
  if (isLoadLimited(places) && load > loadLimit) {
    return { kind: "over", passed: "load", found: load, limit: loadLimit };
  }
  if (freeMemoryMegabytes < freeMemoryFloorMegabytes) {
    return {
      kind: "over",
      passed: "free-memory",
      found: freeMemoryMegabytes,
      limit: freeMemoryFloorMegabytes,
    };
  }
  return { kind: "under", load, freeMemoryMegabytes };
}

export function placesOpenFor(
  reading: MachineReading,
  { maxConcurrentStreams: highest, places }: Pick<Policy, "maxConcurrentStreams" | "places">,
  heldNow: number,
): PlacesOpen {
  switch (reading.kind) {
    case "unwatched":
    case "under":
      return { open: highest, why: reading };
    case "over":
    case "unread":
      return { open: Math.min(highest, Math.max(places.lowest, heldNow)), why: reading };
  }
}
