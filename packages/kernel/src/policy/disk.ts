import { z } from "zod";
import { BYTES_PER_GIGABYTE } from "../shared/units.ts";

/** No floor at all: boros never waits for the disk. */
const MIN_DISK_FLOOR_GIGABYTES = 0;

/** Room for the workspaces of the default number of streams, about a gigabyte each, with their evidence and the database. */
const DEFAULT_DISK_FLOOR_GIGABYTES = 5;

/** More than any volume has free: a floor this high makes every disk look full, as a scenario wants it. */
export const MAX_DISK_FLOOR_GIGABYTES = 1_000_000;

export const DiskSchema = z
  .strictObject({
    /**
     * How many gigabytes the volume that holds the data folder keeps free. Under it, boros starts no
     * run, gate or review, and waits until there is room again. Zero never waits.
     */
    floorGigabytes: z
      .number()
      .int()
      .min(MIN_DISK_FLOOR_GIGABYTES)
      .max(MAX_DISK_FLOOR_GIGABYTES)
      .default(DEFAULT_DISK_FLOOR_GIGABYTES),
  })
  .readonly();
type DiskFloor = z.infer<typeof DiskSchema>;

/**
 * Whether a volume with this many bytes free is under the floor of the policy. A floor of zero never
 * is: no count of bytes is under it.
 */
export function isDiskShort(freeBytes: number, policy: { readonly disk: DiskFloor }): boolean {
  return freeBytes < policy.disk.floorGigabytes * BYTES_PER_GIGABYTE;
}
