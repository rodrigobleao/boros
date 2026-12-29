import { join } from "node:path";
import { type GateOfRound, type IsWaitGivenUp, RoundCutShort } from "@boros/application";
import { foldersIn, markStopped, stopJob } from "@boros/jobs";

export async function endEveryGateOfRound(folderOfRound: string): Promise<string[]> {
  markStopped(folderOfRound);
  const foldersOfGates = foldersIn(folderOfRound).map((name) => join(folderOfRound, name));
  for (const folderOfGate of foldersOfGates) await stopJob(folderOfGate);
  return foldersOfGates;
}

export function refuseToStartOnceGivenUp(gate: GateOfRound, isGivenUp: IsWaitGivenUp | undefined): void {
  if (isGivenUp?.())
    throw new RoundCutShort(`Nobody waits for the round any more, so the gate ${gate.name} is not started.`);
}
