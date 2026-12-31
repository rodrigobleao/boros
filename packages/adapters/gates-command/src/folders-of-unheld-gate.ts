import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type EffectRef, type SubjectOfTrouble, saidBy, subjectThatEnded } from "@boros/application";
import {
  type ExecResult,
  type ExecSpec,
  foldersIn,
  letOwnerRemoveFolder,
  makeEmptyTemporaryFolderOfJob,
  OWNER_ONLY_FOLDER_MODE,
  removeTemporaryFolderOfEndedJob,
  removeTemporaryFolderOfJob,
  runCommand,
  temporaryFolderOfJob,
} from "@boros/jobs";

const WHOSE_FOLDER = "a gate";

function foldersOfUnheldGate(folderOfGate: string): Record<"HOME" | "TMPDIR", string> {
  return { HOME: join(folderOfGate, "home"), TMPDIR: temporaryFolderOfJob(folderOfGate) };
}

export function removeTemporaryFolderOfGate(folderOfGate: string): void {
  removeTemporaryFolderOfJob(folderOfGate, WHOSE_FOLDER);
}

export function subjectOfTemporaryFoldersOfRound(round: EffectRef): SubjectOfTrouble {
  return subjectThatEnded(`the temporary folders of the round ${round.id} of the stream ${round.stream}`);
}

export function explainTemporaryFoldersNotRemoved(foldersOfGates: readonly string[]): string[] {
  return foldersOfGates.flatMap((folderOfGate) => {
    try {
      removeTemporaryFolderOfGate(folderOfGate);
      return [];
    } catch (failure) {
      return [`The temporary folder of a gate that ended was not removed: ${saidBy(failure)}`];
    }
  });
}

function makeFoldersOfUnheldGate(folderOfGate: string): void {
  const { HOME } = foldersOfUnheldGate(folderOfGate);
  letOwnerRemoveFolder(folderOfGate);
  rmSync(HOME, { recursive: true, force: true });
  makeEmptyTemporaryFolderOfJob(folderOfGate, WHOSE_FOLDER);
  mkdirSync(HOME, { mode: OWNER_ONLY_FOLDER_MODE });
}

export async function removeTemporaryFoldersLeftInRound(folderOfRound: string): Promise<void> {
  for (const name of foldersIn(folderOfRound))
    await removeTemporaryFolderOfEndedJob(join(folderOfRound, name), WHOSE_FOLDER);
}

export async function runInFoldersOfUnheldGate(
  folderOfGate: string,
  spec: ExecSpec,
  slowestPollMs: number | undefined,
  sharedStop: string,
): Promise<ExecResult | undefined> {
  const inItsFolders = {
    ...spec,
    env: { ...spec.env, ...foldersOfUnheldGate(folderOfGate) },
    makeFolderReady: () => makeFoldersOfUnheldGate(folderOfGate),
  };
  const result = await runCommand(folderOfGate, inItsFolders, slowestPollMs, sharedStop);
  await removeTemporaryFolderOfEndedJob(folderOfGate, WHOSE_FOLDER);
  return result;
}
