import { saidBy } from "@boros/application";
import type { CommitId } from "@boros/kernel";
import { SCHEMA_VERSION } from "@boros/store-sqlite";
import { z } from "zod";
import { readTrialOfUpdate, type TrialOfUpdate, type TrialRead } from "./update-trial.ts";

const TrialThatHoldsSchema = z.object({
  judgeBegan: z.literal(true),
  tablesOfLeft: z.number().lt(SCHEMA_VERSION),
});

function readTrialOrSayWhere(dataDir: string): TrialRead {
  try {
    return readTrialOfUpdate(dataDir);
  } catch (cause) {
    throw new Error(
      `Whether this version is on trial cannot be read in the data folder ${dataDir}: ${saidBy(cause)}`,
      { cause },
    );
  }
}

export function findTrialThatHoldsVersion(
  running: CommitId | undefined,
  dataDir: string,
): TrialOfUpdate | undefined {
  const read = readTrialOrSayWhere(dataDir);
  if (read.kind !== "open" || read.trial.taken !== running) return undefined;
  return TrialThatHoldsSchema.safeParse(read.trial).success ? read.trial : undefined;
}
