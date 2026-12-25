import {
  BYTES_PER_MEGABYTE,
  compareMachineWithLimits,
  isMachineWatched,
  type MachineReading,
  type PlacesOpen,
  type Policy,
  placesOpenFor,
} from "@boros/kernel";
import { type DiskReading, ROOM, readDisk } from "./disk.ts";
import type { Application } from "./ports.ts";
import { saidBy } from "./troubles.ts";

export type SeenByPass = { readonly disk: DiskReading; readonly places: PlacesOpen };
export type LimitsOnNextWake = Pick<SeenByPass, "disk"> & { readonly places: Pick<PlacesOpen, "open"> };

const UNWATCHED_MACHINE: MachineReading = { kind: "unwatched" };
const NO_PLACES_HELD = 0;

export async function readMachine(
  app: Pick<Application, "machineGauge" | "policy">,
): Promise<MachineReading> {
  if (!isMachineWatched(app.policy)) return UNWATCHED_MACHINE;
  try {
    const { oneMinuteLoadAverage, bytesFreeForNewWork } = await app.machineGauge.readLoadAndFreeMemory();
    const freeMemoryMegabytes = bytesFreeForNewWork / BYTES_PER_MEGABYTE;
    return compareMachineWithLimits({ load: oneMinuteLoadAverage, freeMemoryMegabytes }, app.policy);
  } catch (failure) {
    return { kind: "unread", why: saidBy(failure) };
  }
}

export function holdsBackNewPlaces({ kind }: MachineReading): boolean {
  return kind === "over" || kind === "unread";
}

export function seenWithNothingHeldBack(policy: Policy): LimitsOnNextWake {
  return { disk: ROOM, places: { open: policy.maxConcurrentStreams } };
}

export async function readDiskAndMachineAfterFailure(
  app: Pick<Application, "disk" | "machineGauge" | "policy">,
): Promise<SeenByPass> {
  const disk = await readDisk(app);
  return { disk, places: placesOpenFor(await readMachine(app), app.policy, NO_PLACES_HELD) };
}
