import { execFileSync, spawnSync } from "node:child_process";

export type CommitMessage = Readonly<{ id: string; message: string }>;

const EXIT_OF_GIT_WHEN_THERE_IS_NO_COMMIT = 1;
const EXIT_OK = 0;
const END_OF_ID = "\0";
const END_OF_COMMIT = "\x1e";
const FORMAT_OF_EACH_COMMIT = "--format=%H%x00%B%x1e";

function hasRepositoryCommits(repositoryRoot: string): boolean {
  const head = spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  if (head.status === EXIT_OF_GIT_WHEN_THERE_IS_NO_COMMIT) return false;
  if (head.status !== EXIT_OK) {
    throw new Error(`git could not read the commit of HEAD in ${repositoryRoot}: ${head.stderr.trim()}`);
  }
  return true;
}

/** The messages of the commits that HEAD reaches: all of them on a machine, the one checked out in a shallow clone. */
export function listMessagesOfCommitsOfHead(repositoryRoot: string): CommitMessage[] {
  if (!hasRepositoryCommits(repositoryRoot)) return [];
  const log = execFileSync("git", ["log", FORMAT_OF_EACH_COMMIT, "HEAD"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  return log
    .split(END_OF_COMMIT)
    .map((entry) => entry.trimStart())
    .filter((entry) => entry !== "")
    .map((entry) => {
      const endOfId = entry.indexOf(END_OF_ID);
      return { id: entry.slice(0, endOfId), message: entry.slice(endOfId + END_OF_ID.length) };
    });
}
