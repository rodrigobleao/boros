import { type Instant, InstantSchema, MS_PER_DAY } from "@boros/kernel";

export function startOfLastDays(now: Instant, days: number): Instant {
  return InstantSchema.parse(Math.max(0, now - days * MS_PER_DAY));
}
