import type { Clock } from "@boros/application";
import { InstantSchema } from "@boros/kernel";

export const CLOCK: Clock = { now: () => InstantSchema.parse(Date.now()) };
