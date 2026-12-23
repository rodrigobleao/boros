import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The most that git may print: a change of this size is no change to try line by line. */
const GIT_OUTPUT_BYTES = 100_000_000;

// unobservable: the folder is gone before this answers, so its name is seen by nobody
const TEMP_PREFIX = "boros-mutation-index-";

/**
 * How git is asked for the patch, whatever the person who runs this has set git to do: no colors,
 * no program of theirs to compare files or to read them, and a file that moved said to have moved.
 * The files are named from the folder, and only the ones under it: a project may be a folder inside
 * a repository, and the rest of the repository is not its change.
 */
const PLAIN = ["--no-color", "--no-ext-diff", "--no-textconv", "--find-renames", "--relative"];

function git(root: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env): string {
  return execFileSync("git", [...args], { cwd: root, env, encoding: "utf8", maxBuffer: GIT_OUTPUT_BYTES });
}

/**
 * The change of a folder since it left a commit, as a patch: everything it holds now that the
 * commit would not, new files included. It is worked out in an index of its own, so the index of
 * the folder is left as it is.
 */
export function patchSince(root: string, since: string): string {
  const home = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(home, "index") };
    const fork = git(root, ["merge-base", "HEAD", since]).trim();
    git(root, ["read-tree", "HEAD"], env);
    git(root, ["add", "--all"], env);
    return git(root, ["diff", "--cached", ...PLAIN, fork], env);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
