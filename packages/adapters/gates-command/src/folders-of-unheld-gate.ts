import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, rmSync, type Stats } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EffectRef, type SubjectOfTrouble, saidBy, subjectThatEnded } from "@boros/application";
import {
  type ExecResult,
  type ExecSpec,
  endWhatLostJobLeft,
  foldersIn,
  isUnderWay,
  runCommand,
} from "@boros/jobs";
import { letOwnerRemoveFolder, OWNER_MAY_ALL_MODE } from "./gate-folder.ts";

const TEMPORARY_FOLDER_PREFIX = "boros-";
// why: macOS takes at most 104 bytes for the path of a socket; held by "listens on a socket in its temporary folder, however long the data folder, the stream and the gate are named"
const TEMPORARY_FOLDER_DIGEST_CHARS = 16;

export class TemporaryFolderRefused extends Error {}

function temporaryFolderOfGate(folderOfGate: string): string {
  const digest = createHash("sha256").update(folderOfGate).digest("hex");
  return join(tmpdir(), `${TEMPORARY_FOLDER_PREFIX}${digest.slice(0, TEMPORARY_FOLDER_DIGEST_CHARS)}`);
}

function foldersOfUnheldGate(folderOfGate: string): Record<"HOME" | "TMPDIR", string> {
  return { HOME: join(folderOfGate, "home"), TMPDIR: temporaryFolderOfGate(folderOfGate) };
}

function lookWithoutFollowingLink(path: string): Stats | undefined {
  return lstatSync(path, { throwIfNoEntry: false });
}

function nameWhatIsNoOwnFolder(found: Stats): string | undefined {
  if (found.isSymbolicLink()) return "a link";
  if (!found.isDirectory()) return "not a folder";
  return found.uid === process.getuid?.() ? undefined : "a folder of another user";
}

function refuseWhatIsNoOwnFolder(path: string, found: Stats): void {
  const stranger = nameWhatIsNoOwnFolder(found);
  if (stranger === undefined) return;
  throw new TemporaryFolderRefused(
    `${path} is the place of the temporary folder of a gate, and what is there is ${stranger}. boros left it as it is: see whose it is and take it away.`,
  );
}

export function removeTemporaryFolderOfGate(folderOfGate: string): void {
  const folder = temporaryFolderOfGate(folderOfGate);
  const found = lookWithoutFollowingLink(folder);
  if (found === undefined) return;
  refuseWhatIsNoOwnFolder(folder, found);
  letOwnerRemoveFolder(folder);
  rmSync(folder, { recursive: true, force: true });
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
  const { HOME, TMPDIR } = foldersOfUnheldGate(folderOfGate);
  letOwnerRemoveFolder(folderOfGate);
  rmSync(HOME, { recursive: true, force: true });
  removeTemporaryFolderOfGate(folderOfGate);
  for (const folder of [HOME, TMPDIR]) mkdirSync(folder, { mode: OWNER_MAY_ALL_MODE });
}

async function removeTemporaryFolderOfEndedGate(folderOfGate: string): Promise<void> {
  const found = lookWithoutFollowingLink(temporaryFolderOfGate(folderOfGate));
  if (found === undefined || (await isUnderWay(folderOfGate))) return;
  if ((await endWhatLostJobLeft(folderOfGate)) === "leader_is_alive") return;
  removeTemporaryFolderOfGate(folderOfGate);
}

export async function removeTemporaryFoldersLeftInRound(folderOfRound: string): Promise<void> {
  for (const name of foldersIn(folderOfRound))
    await removeTemporaryFolderOfEndedGate(join(folderOfRound, name));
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
  await removeTemporaryFolderOfEndedGate(folderOfGate);
  return result;
}
