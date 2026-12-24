import type { Clock } from "@boros/application";
import { InstantSchema } from "@boros/kernel";

/** The clock of the machine: the one place of boros that reads the time. */
export const CLOCK: Clock = { now: () => InstantSchema.parse(Date.now()) };
