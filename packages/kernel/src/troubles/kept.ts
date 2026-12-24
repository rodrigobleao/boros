import { z } from "zod";
import type { Policy } from "../policy/policy.ts";
import { type Instant, InstantSchema } from "../shared/instant.ts";
import { MS_PER_DAY } from "../shared/units.ts";

/**
 * A trouble as it is kept while it is open: what it is about, named the same way every time, what
 * is wrong in the words it was told in, and when it was told first and last. The store keeps it so
 * that it survives a restart, and parses it with this schema when it reads it back.
 */
export const KeptTroubleSchema = z
  .strictObject({
    about: z.string(),
    words: z.string(),
    firstTold: InstantSchema,
    lastTold: InstantSchema,
  })
  .readonly();
export type KeptTrouble = z.infer<typeof KeptTroubleSchema>;

/**
 * What is kept once everything that is wrong with `about` at `at` was told. `kept` holds the troubles
 * that are open: whoever calls forgets the others before, see `troublesForgottenBefore`, so that one
 * that was over starts again. A trouble told again keeps when it was told first, one told for the first time starts then, and one of `about` that is
 * not told any more is over: the thing works again in that respect. Troubles of anything else stay
 * as they were, where they were, and those of `about` come after them in the order they were told.
 */
export function mergeTelling(
  kept: readonly KeptTrouble[],
  about: string,
  wrong: readonly string[],
  at: Instant,
): KeptTrouble[] {
  const others = kept.filter((trouble) => trouble.about !== about);
  const before = new Map(kept.filter((trouble) => trouble.about === about).map((t) => [t.words, t]));
  // The same words told twice in one telling are one trouble.
  const told = [...new Set(wrong)].map((words) => ({
    about,
    words,
    firstTold: before.get(words)?.firstTold ?? at,
    lastTold: at,
  }));
  return [...others, ...told];
}

/**
 * The instant before which a trouble last told is no longer open: the days of the policy before
 * `now`, or the start of time when `now` is not that far from it.
 */
export function troublesForgottenBefore(now: Instant, policy: Policy): Instant {
  const since = now - policy.troubles.forgetAfterDays * MS_PER_DAY;
  return InstantSchema.parse(Math.max(0, since + 1));
}

/**
 * Whether a trouble is still open at `now`: it was told again less than the days of the policy
 * before. One that is not told again was either over without anyone saying so, as when the thing it
 * is about is no longer there, or is told nowhere any more.
 */
export function isTroubleOpen(trouble: KeptTrouble, now: Instant, policy: Policy): boolean {
  return trouble.lastTold >= troublesForgottenBefore(now, policy);
}
