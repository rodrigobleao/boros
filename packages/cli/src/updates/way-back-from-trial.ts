import { join } from "node:path";
import { type Application, saidBy } from "@boros/application";
import { findWhoReadsDatabase } from "@boros/store-sqlite";
import { DATABASE_FILE } from "../constants.ts";
import type { InstallationNamed } from "../installation/installation-flags.ts";
import { type EndOfGoingBack, goBackToPreviousVersion } from "./put-back.ts";
import { undoHalfOfGoingBack } from "./runtime-folders.ts";
import type { RuntimeOfBoros } from "./self-updates.ts";
import type { TrialOfUpdate } from "./update-trial.ts";
import { goBackWithStore } from "./way-back-with-store.ts";

export type InstallationOnTrial = Pick<Application, "clock"> & {
  readonly given: InstallationNamed;
  readonly runtime: RuntimeOfBoros;
  readonly openStore: () => Application["store"];
};

const leaveToOneTelling = () => {};

function isStoreReadByThisBoros({ given }: InstallationOnTrial): boolean {
  return findWhoReadsDatabase(join(given.dataDir, DATABASE_FILE)).kind === "thisBoros";
}

async function goBackWithFoldersAlone(
  { clock, given, runtime, openStore }: InstallationOnTrial,
  why: string,
): Promise<EndOfGoingBack> {
  const store = openStore();
  try {
    const refusal = { stage: "trial", printed: why, kept: "start" } as const;
    return await goBackToPreviousVersion({ store, clock }, { given, runtime, refusal }, leaveToOneTelling);
  } finally {
    await store.close();
  }
}

export async function goBackFromTrial(
  installation: InstallationOnTrial,
  trial: Pick<TrialOfUpdate, "left" | "taken">,
  why: string,
  endVersionServed: () => Promise<unknown>,
): Promise<EndOfGoingBack> {
  const { clock, given, runtime } = installation;
  try {
    undoHalfOfGoingBack(runtime.folder, trial.taken);
    if (isStoreReadByThisBoros(installation)) {
      const end = await goBackWithFoldersAlone(installation, why);
      if (end.kind !== "nothingMoved") await endVersionServed();
      // why: a version that is slow to copy its store may change the tables after the first look, until it ended; held by "goes back with the store too when the version changed the tables %s"
      if (isStoreReadByThisBoros(installation)) return end;
    }
    return await goBackWithStore({ clock, given, runtime, trial, why, endVersionServed });
  } catch (failure) {
    return { kind: "nothingMoved", why: saidBy(failure) };
  }
}
