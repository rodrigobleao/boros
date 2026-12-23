import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const END_OF_PATH_IN_GIT_LIST = "\0";

export function listPathsGitDoesNotIgnore(repositoryRoot: string): string[] {
  const listedByGit = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  return listedByGit
    .split(END_OF_PATH_IN_GIT_LIST)
    .filter((path) => path !== "" && existsSync(join(repositoryRoot, path)));
}
