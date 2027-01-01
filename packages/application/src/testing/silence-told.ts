import {
  type EffectId,
  type Instant,
  InstantSchema,
  MINUTES_PER_HOUR,
  MS_PER_MINUTE,
  MS_PER_SECOND,
} from "@boros/kernel";
import type { ForgeSilence } from "../gates/remote-checks.ts";
import type { WorkStore } from "../ports.ts";
import { runUntilIdle } from "../service/run.ts";
import type { HandClock } from "./clocks.ts";
import type { TestApplication } from "./fakes.ts";
import { workOverPausesFor } from "./pauses.ts";
import { CALL_WITHOUT_ANSWER } from "./silent-forge.ts";
import type { RecordedTroubles } from "./troubles.ts";

export const SILENCE_BEFORE_TOLD_MS = (MINUTES_PER_HOUR / 2) * MS_PER_MINUTE;
export const LONGEST_PAUSE_MS = 300 * MS_PER_SECOND;

type ShopWithClock = { readonly app: TestApplication; readonly clock: HandClock };

export function aboutSilentForgeOf(project: string): string {
  return `the answers of the forge about the checks of the project ${project}`;
}

export function wordsOfSilence(since: number, project = "shop", firstFailure = CALL_WITHOUT_ANSWER): string {
  const began = new Date(since).toISOString();
  return [
    `The forge has given no answer about the checks of the project ${project} since ${began}.`,
    "The streams that wait for it keep their place, and boros goes on asking by itself.",
    `The first call that failed: ${firstFailure}`,
  ].join(" ");
}

export function readWhatIsToldOfSilence(troubles: RecordedTroubles, project = "shop") {
  return troubles.lastToldOf(aboutSilentForgeOf(project));
}

export function listWordsToldOfSilence({ ofSilentForges }: RecordedTroubles): string[] {
  return [...new Set(ofSilentForges.flatMap(({ wrong }) => wrong))];
}

export async function workUntilSilenceIsTold({ app, clock }: ShopWithClock): Promise<Instant> {
  const since = clock.now();
  await workOverPausesFor(app, clock, SILENCE_BEFORE_TOLD_MS);
  await runUntilIdle(app);
  return InstantSchema.parse(since);
}

export class StoreNotingSilences implements WorkStore {
  readonly noted: { readonly id: EffectId; readonly silence: ForgeSilence | undefined }[] = [];
  private readonly store: WorkStore;

  constructor(store: WorkStore) {
    this.store = store;
  }

  transaction: WorkStore["transaction"] = (work) =>
    this.store.transaction((tx) =>
      work({
        ...tx,
        recordForgeSilence: (id, silence) => {
          this.noted.push({ id, silence });
          return tx.recordForgeSilence(id, silence);
        },
      }),
    );

  close: WorkStore["close"] = () => this.store.close();
}
