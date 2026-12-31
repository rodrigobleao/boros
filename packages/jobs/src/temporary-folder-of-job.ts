import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, rmSync, type Stats } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isAbsence } from "@boros/kernel";
import { OWNER_ONLY_FOLDER_MODE } from "./constants.ts";
import { endWhatLostJobLeft } from "./control.ts";
import { LEADER_IS_ALIVE } from "./end-outside-group.ts";
import { foldersIn } from "./job-files.ts";
import { isUnderWay } from "./where-job-is.ts";

const TEMPORARY_FOLDER_PREFIX = "boros-";
// why: macOS takes at most 104 bytes for the path of a socket; held by "listens on a socket in its temporary folder, however long the data folder, the stream and the gate are named"
const TEMPORARY_FOLDER_DIGEST_CHARS = 16;

export class TemporaryFolderRefused extends Error {}

export function temporaryFolderOfJob(folderOfJob: string): string {
  const digest = createHash("sha256").update(folderOfJob).digest("hex");
  return join(tmpdir(), `${TEMPORARY_FOLDER_PREFIX}${digest.slice(0, TEMPORARY_FOLDER_DIGEST_CHARS)}`);
}

function lookWithoutFollowingLink(path: string): Stats | undefined {
  return lstatSync(path, { throwIfNoEntry: false });
}

function nameWhatIsNoOwnFolder(found: Stats): string | undefined {
  if (found.isSymbolicLink()) return "a link";
  if (!found.isDirectory()) return "not a folder";
  return found.uid === process.getuid?.() ? undefined : "a folder of another user";
}

function refuseWhatIsNoOwnFolder(path: string, found: Stats, whoseFolder: string): void {
  const stranger = nameWhatIsNoOwnFolder(found);
  if (stranger === undefined) return;
  throw new TemporaryFolderRefused(
    `${path} is the place of the temporary folder of ${whoseFolder}, and what is there is ${stranger}. boros left it as it is: see whose it is and take it away.`,
  );
}

export function letOwnerRemoveFolder(folder: string): void {
  try {
    chmodSync(folder, OWNER_ONLY_FOLDER_MODE);
  } catch (error) {
    // why: two that wait for one job may both remove a folder it left; held by "is no failure when another removes the folder at the same moment"
    if (isAbsence(error)) return;
    throw error;
  }
  for (const name of foldersIn(folder)) letOwnerRemoveFolder(join(folder, name));
}

export function removeTemporaryFolderOfJob(folderOfJob: string, whoseFolder: string): void {
  const folder = temporaryFolderOfJob(folderOfJob);
  const found = lookWithoutFollowingLink(folder);
  if (found === undefined) return;
  refuseWhatIsNoOwnFolder(folder, found, whoseFolder);
  letOwnerRemoveFolder(folder);
  rmSync(folder, { recursive: true, force: true });
}

export function makeEmptyTemporaryFolderOfJob(folderOfJob: string, whoseFolder: string): void {
  removeTemporaryFolderOfJob(folderOfJob, whoseFolder);
  mkdirSync(temporaryFolderOfJob(folderOfJob), { mode: OWNER_ONLY_FOLDER_MODE });
}

export async function removeTemporaryFolderOfEndedJob(
  folderOfJob: string,
  whoseFolder: string,
): Promise<void> {
  const found = lookWithoutFollowingLink(temporaryFolderOfJob(folderOfJob));
  if (found === undefined || (await isUnderWay(folderOfJob))) return;
  if ((await endWhatLostJobLeft(folderOfJob)) === LEADER_IS_ALIVE) return;
  removeTemporaryFolderOfJob(folderOfJob, whoseFolder);
}
