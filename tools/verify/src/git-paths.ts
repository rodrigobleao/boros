import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";

const END_OF_PATH_IN_GIT_LIST = "\0";

function isPathThere(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false }) !== undefined;
}

/** The paths of the repository that are there. One that cannot be looked at fails, and is not taken for one that is gone. */
export function listPathsGitDoesNotIgnore(repositoryRoot: string): string[] {
  const listedByGit = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  return listedByGit
    .split(END_OF_PATH_IN_GIT_LIST)
    .filter((path) => path !== "" && isPathThere(join(repositoryRoot, path)));
}
