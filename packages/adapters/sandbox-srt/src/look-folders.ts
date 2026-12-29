import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { saidBy } from "@boros/application";
import { ownStart, startOf, stopJob } from "@boros/jobs";
import { foldersOfJobsOfProbe } from "./probe-layout.ts";

const FOLDER_PREFIX = "boros-sandbox-look-";
const NAME_OF_FOLDER_OF_LOOK = /^boros-sandbox-look-(\d+)-([0-9a-f]{16})-([0-9A-Za-z]{6})$/;
const DIGEST_OF_START_CHARS = 16;

export type MachineOfLook = {
  readonly temporaryFolder: () => string;
  readonly userId: () => number;
  readonly ownStart: () => string;
  readonly startOf: (pid: number) => Promise<string | undefined>;
  readonly endJob: (dir: string) => Promise<void>;
};

export const MACHINE_THAT_LOOKS: MachineOfLook = {
  temporaryFolder: tmpdir,
  userId: () => userInfo().uid,
  ownStart,
  startOf,
  endJob: stopJob,
};

function digestOfStart(start: string): string {
  return createHash("sha256").update(start).digest("hex").slice(0, DIGEST_OF_START_CHARS);
}

function realTemporaryFolder(machine: MachineOfLook): string {
  return realpathSync(machine.temporaryFolder());
}

function prefixOfOwnFolders(machine: MachineOfLook): string {
  return `${FOLDER_PREFIX}${process.pid}-${digestOfStart(machine.ownStart())}-`;
}

const foldersUnderWayHere = new Set<string>();

export function makeFolderOfLook(machine: MachineOfLook): string {
  const folder = mkdtempSync(join(realTemporaryFolder(machine), prefixOfOwnFolders(machine)));
  foldersUnderWayHere.add(folder);
  return folder;
}

export async function removeFolderOrTellWhy(folder: string, machine: MachineOfLook): Promise<string[]> {
  try {
    await Promise.all(foldersOfJobsOfProbe(folder).map((job) => machine.endJob(job)));
    rmSync(folder, { recursive: true, force: true });
    return [];
  } catch (error) {
    return [saidBy(error)];
  } finally {
    foldersUnderWayHere.delete(folder);
  }
}

async function clearFolderUnlessUnderWay(
  root: string,
  name: string,
  machine: MachineOfLook,
): Promise<string[]> {
  const [, pid, digest, suffix] = NAME_OF_FOLDER_OF_LOOK.exec(name) ?? [];
  const folder = join(root, name);
  if (pid === undefined || statSync(folder).uid !== machine.userId()) return [];
  const start = await machine.startOf(Number(pid));
  const isMakerAlive = start !== undefined && digestOfStart(start) === digest;
  if (isMakerAlive && (Number(pid) !== process.pid || foldersUnderWayHere.has(folder))) return [];
  const taken = join(root, `${prefixOfOwnFolders(machine)}${suffix}`);
  // why: two looks may find one folder at the same time, and only one of them can give it a name of its own; held by "is cleared by one look alone when two find it at the same time"
  renameSync(folder, taken);
  foldersUnderWayHere.add(taken);
  return removeFolderOrTellWhy(taken, machine);
}

export async function clearFoldersOfEndedLooks(machine: MachineOfLook): Promise<string[]> {
  const root = realTemporaryFolder(machine);
  const folders = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  const failures: string[] = [];
  for (const { name } of folders) {
    try {
      failures.push(...(await clearFolderUnlessUnderWay(root, name, machine)));
    } catch (error) {
      if (existsSync(join(root, name))) failures.push(saidBy(error));
    }
  }
  return failures;
}
