import { isTroubleOpen, type KeptTrouble, mergeTelling, troublesForgottenBefore } from "@boros/kernel";
import type { Application } from "./ports.ts";

/** What keeping the troubles reaches: the store, where they are kept, the time, and the policy. */
export type Keeper = Pick<Application, "store" | "clock" | "policy">;

/**
 * Records one telling: what is wrong now with `about`, in the words it was said in, and nothing
 * when all is well with it again. In one transaction, every trouble that was told no more for the
 * days of the policy is forgotten, and the telling is merged into what is still kept of `about`.
 * Repeated, it keeps the same troubles, told last at the instant of the repetition.
 */
export async function recordTelling(app: Keeper, about: string, wrong: readonly string[]): Promise<void> {
  const now = app.clock.now();
  await app.store.transaction(async (tx) => {
    // Forgotten first: a trouble that is over and is told again is a new one, open since now.
    await tx.forgetTroubles(troublesForgottenBefore(now, app.policy));
    const merged = mergeTelling(await tx.troubles(), about, wrong, now);
    await tx.keepTroubles(
      about,
      merged.filter((trouble) => trouble.about === about),
    );
  });
}

/**
 * The troubles that are open now, the one told first first, in the words they were told in. One
 * is open from when it was told until the thing it is about was told with nothing wrong, or until
 * the days of the policy passed with no new telling of it.
 */
export async function openTroubles(app: Keeper): Promise<KeptTrouble[]> {
  return openAmong(await app.store.transaction((tx) => tx.troubles()), app);
}

/**
 * Of the troubles kept, the ones that are open now, in the order they were kept: for whoever read
 * them from a store that it may not open as the store, and shows them as `openTroubles` does.
 */
export function openAmong(
  kept: readonly KeptTrouble[],
  app: Pick<Keeper, "clock" | "policy">,
): KeptTrouble[] {
  const now = app.clock.now();
  return kept.filter((trouble) => isTroubleOpen(trouble, now, app.policy));
}
