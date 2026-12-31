import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema, type RunRequest } from "@boros/application";
import { type FolderCommandsMayWrite, runRequest } from "@boros/application/testing";
import { learnPlacesOfPaths } from "@boros/jobs";

export function makeFoldersOfRun() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-folders-of-run-")));
  const workspaces = join(root, "workspaces");
  const folders = {
    workspace: join(workspaces, "stream-1"),
    cache: join(root, "cache"),
    elsewhere: join(root, "elsewhere"),
    job: join(root, "job"),
  };
  for (const folder of Object.values(folders)) mkdirSync(folder, { recursive: true });
  return { root, workspaces, ...folders };
}
export type FoldersOfTest = ReturnType<typeof makeFoldersOfRun>;

export function replaceByLink(folder: string, target: string): void {
  if (lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(folder);
  else rmSync(folder, { recursive: true, force: true });
  symlinkSync(target, folder);
}

export function putFolderBack(folder: string): void {
  unlinkSync(folder);
  mkdirSync(folder);
}

export function requestWithPlaces(
  { workspace, workspaces }: FoldersOfTest,
  isolation: Readonly<Record<string, unknown>> = {},
  parts: Partial<RunRequest> = {},
): RunRequest {
  const read = IsolationSchema.parse(isolation);
  const places = learnPlacesOfPaths([workspaces, ...read.writablePaths, ...read.readablePaths]);
  const knownPlaces = { places, recordOfPlaces: {} };
  return runRequest({ path: workspace, isolation: read, knownPlaces, ...parts });
}

function nameByLinkAboveFolder(folder: string, root: string): string {
  const above = join(root, "link-of-system");
  if (!existsSync(above)) symlinkSync(root, above);
  return folder.replace(root, above);
}

export function chooseFolderToChange(changed: FolderCommandsMayWrite, folders: FoldersOfTest): string {
  switch (changed) {
    case "the workspace":
      return folders.workspace;
    case "the temporary folder of the job":
      return join(folders.job, "tmp");
    case "a folder of the policy":
      return folders.cache;
    case "a folder of the policy that is not there yet":
      return join(folders.root, "to-come");
    case "a folder of the policy named through a link of the system":
      return nameByLinkAboveFolder(folders.cache, folders.root);
  }
}
