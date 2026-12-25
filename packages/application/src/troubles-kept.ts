import {
  instantBeforeWhichTroublesAreForgotten,
  isTroubleOpen,
  type KeptTrouble,
  mergeTellingIntoKeptTroubles,
} from "@boros/kernel";
import type { Application } from "./ports.ts";

export type Keeper = Pick<Application, "store" | "clock" | "policy">;

export async function recordTelling(app: Keeper, about: string, wrong: readonly string[]): Promise<void> {
  const now = app.clock.now();
  await app.store.transaction(async (tx) => {
    // why: a trouble that was over and is told again is a new one, open since now; held by "starts again a trouble that was over because the days passed, though the store still kept it"
    await tx.forgetTroublesLastToldBefore(instantBeforeWhichTroublesAreForgotten(now, app.policy));
    const merged = mergeTellingIntoKeptTroubles(await tx.troublesOldestFirst(), about, wrong, now);
    await tx.replaceTroublesAbout(
      about,
      merged.filter((trouble) => trouble.about === about),
    );
  });
}

export async function openTroubles(app: Keeper & Pick<Application, "troubles">): Promise<KeptTrouble[]> {
  // why: whoever shows the troubles has often just told how their things are; held by "are read only once what was told before is recorded"
  await app.troubles.everyTellingKept();
  return troublesStillOpenAmong(await app.store.transaction((tx) => tx.troublesOldestFirst()), app);
}

export function troublesStillOpenAmong(
  kept: readonly KeptTrouble[],
  app: Pick<Keeper, "clock" | "policy">,
): KeptTrouble[] {
  const now = app.clock.now();
  return kept.filter((trouble) => isTroubleOpen(trouble, now, app.policy));
}
