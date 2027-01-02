import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type GateOfRound, type IsWaitGivenUp, RoundCutShort } from "@boros/application";
import { endJobForNow, foldersIn, markStopped, stopJob, wasJobEndedForNow } from "@boros/jobs";
import { ASKED_FILE } from "./gate-folder.ts";

const ASKED_BY_NO_ONE = "";

function listFoldersOfGates(folderOfRound: string): string[] {
  return foldersIn(folderOfRound).map((name) => join(folderOfRound, name));
}

export async function endEveryGateOfRound(folderOfRound: string): Promise<string[]> {
  markStopped(folderOfRound);
  const foldersOfGates = listFoldersOfGates(folderOfRound);
  for (const folderOfGate of foldersOfGates) await stopJob(folderOfGate);
  return foldersOfGates;
}

export async function endGateNoLongerAsked(folderOfGate: string): Promise<void> {
  // why: a job that was stopped never starts again, so its folder may not be taken for the gate when that is asked again; held by "starts anew a gate that it ended, when the list of gates goes back to it"
  writeFileSync(join(folderOfGate, ASKED_FILE), ASKED_BY_NO_ONE);
  await stopJob(folderOfGate);
}

export async function endGatesOfRoundForNow(folderOfRound: string): Promise<void> {
  for (const folderOfGate of listFoldersOfGates(folderOfRound)) await endJobForNow(folderOfGate);
}

export function hasGateEndedForNow(folderOfRound: string): boolean {
  return listFoldersOfGates(folderOfRound).some(wasJobEndedForNow);
}

export async function refuseToStartOnceGivenUp(
  gate: GateOfRound,
  isGivenUp: IsWaitGivenUp | undefined,
): Promise<void> {
  if (await isGivenUp?.())
    throw new RoundCutShort(`Nobody waits for the round any more, so the gate ${gate.name} is not started.`);
}
