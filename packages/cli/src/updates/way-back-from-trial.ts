import { type Application, saidBy } from "@boros/application";
import type { InstallationNamed } from "../installation/installation-flags.ts";
import { type EndOfGoingBack, goBackToPreviousVersion } from "./put-back.ts";
import { undoHalfOfGoingBack } from "./runtime-folders.ts";
import type { RuntimeOfBoros } from "./self-updates.ts";
import type { TrialOfUpdate } from "./update-trial.ts";

export type InstallationOnTrial = Pick<Application, "clock"> & {
  readonly given: InstallationNamed;
  readonly runtime: RuntimeOfBoros;
  readonly openStore: () => Application["store"];
};

const leaveToOneTelling = () => {};

export async function goBackFromTrial(
  { clock, given, runtime, openStore }: InstallationOnTrial,
  { taken }: Pick<TrialOfUpdate, "taken">,
  why: string,
): Promise<EndOfGoingBack> {
  try {
    undoHalfOfGoingBack(runtime.folder, taken);
    const store = openStore();
    try {
      const refusal = { stage: "trial", printed: why, kept: "start" } as const;
      return await goBackToPreviousVersion({ store, clock }, { given, runtime, refusal }, leaveToOneTelling);
    } finally {
      await store.close();
    }
  } catch (failure) {
    return { kind: "nothingMoved", why: saidBy(failure) };
  }
}
