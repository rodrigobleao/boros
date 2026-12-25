import { z } from "zod";

const MIN_LOWEST_PLACES = 1;
const DEFAULT_LOWEST_PLACES = 1;

const LOAD_LIMIT_THAT_IS_OFF = 0;
const MAX_LOAD_LIMIT = 10_000;

const FREE_MEMORY_FLOOR_MEGABYTES_THAT_IS_OFF = 0;
export const MAX_FREE_MEMORY_FLOOR_MEGABYTES = 100_000_000;

export const PlacesSchema = z
  .strictObject({
    lowest: z.number().int().min(MIN_LOWEST_PLACES).default(DEFAULT_LOWEST_PLACES),
    loadLimit: z.number().min(LOAD_LIMIT_THAT_IS_OFF).max(MAX_LOAD_LIMIT).default(LOAD_LIMIT_THAT_IS_OFF),
    freeMemoryFloorMegabytes: z
      .number()
      .int()
      .min(FREE_MEMORY_FLOOR_MEGABYTES_THAT_IS_OFF)
      .max(MAX_FREE_MEMORY_FLOOR_MEGABYTES)
      .default(FREE_MEMORY_FLOOR_MEGABYTES_THAT_IS_OFF),
  })
  .readonly();
export type PlacesLimits = z.infer<typeof PlacesSchema>;

export function isLoadLimited({ loadLimit }: PlacesLimits): boolean {
  return loadLimit !== LOAD_LIMIT_THAT_IS_OFF;
}

export function isFreeMemoryLimited({ freeMemoryFloorMegabytes }: PlacesLimits): boolean {
  return freeMemoryFloorMegabytes !== FREE_MEMORY_FLOOR_MEGABYTES_THAT_IS_OFF;
}
