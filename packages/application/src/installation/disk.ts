import { BYTES_PER_GIGABYTE, isDiskShort, MS_PER_MINUTE } from "@boros/kernel";
import { workOf } from "../agent/work.ts";
import { saidBy, subjectThatMayWorkAgain } from "../log/troubles.ts";
import type { Application, PendingEffect } from "../ports.ts";

export interface Disk {
  freeBytes(): Promise<number>;
}

/** What the troubles of the disk are about: the volume of the data folder, whatever the stream. */
export const TROUBLE_SUBJECT_OF_THE_DISK = "the disk";

/** A person frees the space, which takes minutes, and a look at the disk costs one call to the system. */
export const DISK_LOOK_AGAIN_MS = MS_PER_MINUTE;

/**
 * What a look at the disk found: room for new work, too little, or nothing it could read. A
 * reading that failed stops no work: boros cannot tell, and the work it would stop is the work
 * that might well fit.
 */
export type DiskReading =
  | { readonly kind: "room" }
  | { readonly kind: "short"; readonly freeBytes: number }
  | { readonly kind: "unread"; readonly why: string };

/** A disk with room for new work, or one that is not watched. */
export const ROOM: DiskReading = { kind: "room" };

/**
 * Looks at the disk of the data folder once, and says whether there is room for new work under
 * the floor of the policy. With no floor, nothing is read.
 */
export async function readDisk(app: Pick<Application, "disk" | "policy">): Promise<DiskReading> {
  // With no floor even an empty disk has room, and a reading could only make a trouble of a failure.
  if (!isDiskShort(0, app.policy)) return ROOM;
  try {
    const freeBytes = await app.disk.freeBytes();
    return isDiskShort(freeBytes, app.policy) ? { kind: "short", freeBytes } : ROOM;
  } catch (failure) {
    return { kind: "unread", why: saidBy(failure) };
  }
}

/** Whole gigabytes, rounded down, so that the words stay the same while the disk stays short. */
export function gigabytesIn(bytes: number): number {
  return Math.floor(bytes / BYTES_PER_GIGABYTE);
}

/** What is wrong with the disk, in words that stand by themselves: nothing when there is room. */
function troublesOf(reading: DiskReading, app: Pick<Application, "policy">): string[] {
  const floor = app.policy.disk.floorGigabytes;
  switch (reading.kind) {
    case "room":
      return [];
    case "short":
      return [
        `The disk of the data folder has ${gigabytesIn(reading.freeBytes)} GB free, under the floor of ${floor} GB of the policy: no run, gate or review starts until there is room again.`,
      ];
    case "unread":
      return [`The free space of the disk of the data folder could not be read. ${reading.why}`];
  }
}

/** Looks at the disk once for a pass of the work, and tells what it found, also when all is well. */
export async function lookAtDisk(
  app: Pick<Application, "disk" | "policy" | "troubles">,
): Promise<DiskReading> {
  const reading = await readDisk(app);
  app.troubles.tell(subjectThatMayWorkAgain(TROUBLE_SUBJECT_OF_THE_DISK), troublesOf(reading, app));
  return reading;
}

/**
 * Whether an effect waits for room on the disk: it starts work outside boros, a session of an
 * agent or a round of gates, while the disk is short. Such an effect is not tried, so it counts no
 * failure and spends no attempt. The others only touch the repository or wait for the checks at the
 * remote, and are carried out.
 */
export function waitsForDisk(reading: DiskReading, pending: PendingEffect): boolean {
  return reading.kind === "short" && workOf(pending).length > 0;
}
