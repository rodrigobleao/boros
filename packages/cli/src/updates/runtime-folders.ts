import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { saidBy } from "@boros/application";
import type { CommitId } from "@boros/kernel";
import { commitOf } from "./commit.ts";

type FolderRename = { readonly from: string; readonly to: string };

export function versionsKeptBeside(folder: string): {
  readonly previous: string;
  readonly discarded: string;
} {
  return { previous: `${folder}.previous`, discarded: `${folder}.discarded` };
}

export function commandLineOfVersionIn(folder: string): string {
  return join(folder, "packages/cli/bin/boros.mjs");
}

function putFolderBackOrSayWhere({ from, to }: FolderRename, why: string): void {
  try {
    renameSync(to, from);
  } catch (failure) {
    throw new Error(
      `${from} was moved to ${to} and could not be put back, so rename it by hand: ${why}; then ${saidBy(failure)}`,
    );
  }
}

export function renameFoldersOrPutThemBack(renames: readonly FolderRename[]): string | undefined {
  const made: FolderRename[] = [];
  try {
    for (const rename of renames) {
      renameSync(rename.from, rename.to);
      made.unshift(rename);
    }
  } catch (failure) {
    const why = saidBy(failure);
    for (const rename of made) putFolderBackOrSayWhere(rename, why);
    return why;
  }
  return undefined;
}

export function renamePreviousVersionIntoPlace(folder: string): string | undefined {
  const { previous, discarded } = versionsKeptBeside(folder);
  return renameFoldersOrPutThemBack([
    { from: folder, to: discarded },
    { from: previous, to: folder },
  ]);
}

export function renameVersionGivenUpIntoPlace(folder: string): string | undefined {
  const { previous, discarded } = versionsKeptBeside(folder);
  return renameFoldersOrPutThemBack([
    { from: folder, to: previous },
    { from: discarded, to: folder },
  ]);
}

export function undoHalfOfGoingBack(folder: string, taken: CommitId): void {
  const { discarded } = versionsKeptBeside(folder);
  if (!existsSync(folder) && commitOf(discarded) === taken) renameSync(discarded, folder);
}
