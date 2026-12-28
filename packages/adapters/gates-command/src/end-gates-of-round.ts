import { join } from "node:path";
import { foldersIn, markStopped, stopJob } from "@boros/jobs";

export async function endEveryGateOfRound(folderOfRound: string): Promise<string[]> {
  markStopped(folderOfRound);
  const foldersOfGates = foldersIn(folderOfRound).map((name) => join(folderOfRound, name));
  for (const folderOfGate of foldersOfGates) await stopJob(folderOfGate);
  return foldersOfGates;
}
