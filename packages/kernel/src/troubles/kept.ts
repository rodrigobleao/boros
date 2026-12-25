import { z } from "zod";
import type { Policy } from "../policy/policy.ts";
import { type Instant, InstantSchema } from "../shared/instant.ts";
import { MS_PER_DAY } from "../shared/units.ts";

export const KeptTroubleSchema = z
  .strictObject({
    about: z.string(),
    words: z.string(),
    firstTold: InstantSchema,
    lastTold: InstantSchema,
  })
  .readonly();
export type KeptTrouble = z.infer<typeof KeptTroubleSchema>;

export function mergeTellingIntoKeptTroubles(
  kept: readonly KeptTrouble[],
  about: string,
  wrong: readonly string[],
  toldAt: Instant,
): KeptTrouble[] {
  const others = kept.filter((trouble) => trouble.about !== about);
  const before = new Map(kept.filter((trouble) => trouble.about === about).map((t) => [t.words, t]));
  const told = [...new Set(wrong)].map((words) => ({
    about,
    words,
    firstTold: before.get(words)?.firstTold ?? toldAt,
    lastTold: toldAt,
  }));
  return [...others, ...told];
}

export function instantBeforeWhichTroublesAreForgotten(now: Instant, policy: Policy): Instant {
  const since = now - policy.troubles.forgetAfterDays * MS_PER_DAY;
  return InstantSchema.parse(Math.max(0, since + 1));
}

export function isTroubleOpen(trouble: KeptTrouble, now: Instant, policy: Policy): boolean {
  return trouble.lastTold >= instantBeforeWhichTroublesAreForgotten(now, policy);
}
