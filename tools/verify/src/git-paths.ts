import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";

const END_OF_PATH_IN_GIT_LIST = "\0";

function isPathThere(path: string): boolean {
  // why: existsSync takes a path that cannot be looked at for one that is gone; held by "fail on a path that cannot be looked at, and do not take it for one that is gone"
  return statSync(path, { throwIfNoEntry: false }) !== undefined;
}

export function listPathsGitDoesNotIgnore(repositoryRoot: string): string[] {
  const listedByGit = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  return listedByGit
    .split(END_OF_PATH_IN_GIT_LIST)
    .filter((path) => path !== "" && isPathThere(join(repositoryRoot, path)));
}
