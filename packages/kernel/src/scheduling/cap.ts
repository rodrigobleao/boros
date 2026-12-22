import { type Instant, InstantSchema } from "../shared/instant.ts";

/** Money that was spent: when, and how much, in millionths of a dollar. */
export type Spend = {
  readonly at: Instant;
  readonly microUsd: number;
};

/**
 * Whether what was spent reached a cap. When it did: how much was spent, and the instant at which
 * enough of it will be older than the window for the rest to be under the cap again.
 */
export type Cap =
  | { readonly reached: false }
  | { readonly reached: true; readonly spentMicroUsd: number; readonly until: Instant };

/**
 * Compares what was spent in the window that ends now with a cap. The window slides: a spend counts
 * from its instant until the window is over for it, so a cap that was reached is left by waiting,
 * and by nothing else.
 */
export function capOver(spends: readonly Spend[], capMicroUsd: number, windowMs: number, now: Instant): Cap {
  const counted = spends.filter((spend) => spend.at <= now && spend.at + windowMs > now);
  const spentMicroUsd = counted.reduce((total, spend) => total + spend.microUsd, 0);
  if (spentMicroUsd < capMicroUsd) return { reached: false };
  let left = spentMicroUsd;
  let until = now;
  for (const spend of [...counted].sort((a, b) => a.at - b.at)) {
    if (left < capMicroUsd) break;
    left -= spend.microUsd;
    until = InstantSchema.parse(spend.at + windowMs);
  }
  return { reached: true, spentMicroUsd, until };
}
