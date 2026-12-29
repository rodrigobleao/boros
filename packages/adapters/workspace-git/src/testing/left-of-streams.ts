import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gitOutput } from "../shared/git.ts";

export const NOTHING_LEFT = { folders: [], exports: [], registrations: [], names: ["refs/heads/main"] };

function foldersIfThere(place: string): string[] {
  return existsSync(place) ? readdirSync(place).sort() : [];
}

export async function streamsLeftIn(workspacesFolder: string, repository: string) {
  const names = await gitOutput(repository, ["for-each-ref", "--format=%(refname)"]);
  return {
    folders: foldersIfThere(workspacesFolder).filter((name) => name !== ".exports"),
    exports: foldersIfThere(join(workspacesFolder, ".exports")),
    registrations: foldersIfThere(join(repository, "worktrees")),
    names: names.split("\n"),
  };
}
