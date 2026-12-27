import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type CommitId, CommitIdSchema } from "@boros/kernel";

/** The most that git may print: a change of this size is no change to try line by line. */
const GIT_OUTPUT_BYTES = 100_000_000;

// unobservable: quiet: the folder is gone before this answers, so its name is seen by nobody
const TEMP_PREFIX = "boros-mutation-index-";

/**
 * How git is asked for the patch, whatever the person who runs this has set git to do: no colors,
 * no program of theirs to compare files or to read them, and a file that moved said to have moved.
 * The files are named from the folder, and only the ones under it: a project may be a folder inside
 * a repository, and the rest of the repository is not its change.
 */
const PLAIN = ["--no-color", "--no-ext-diff", "--no-textconv", "--find-renames", "--relative"];

/**
 * Every file is compared line by line. Git says only that a file differs when it takes it for no
 * text, and it does when a `.gitattributes` of the folder says so, or for one byte in the file:
 * either way a change would choose which of its lines are never tried.
 */
const LINE_BY_LINE = "--text";

function git(root: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env): string {
  return execFileSync("git", [...args], { cwd: root, env, encoding: "utf8", maxBuffer: GIT_OUTPUT_BYTES });
}

export function commitOfProjectFolder(root: string): CommitId {
  const printed = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, stdio: "pipe" });
  return CommitIdSchema.parse(printed.toString().trim());
}

function letObjectFolderReadRepository(folder: string, root: string): void {
  const ofRepository = resolve(root, git(root, ["rev-parse", "--git-path", "objects"]).trim());
  mkdirSync(join(folder, "info"));
  writeFileSync(join(folder, "info", "alternates"), ofRepository);
}

/**
 * The change of a folder since it left a commit, as a patch: everything it holds now that the
 * commit would not, new files included. It is worked out in an index of its own, so the index of
 * the folder is left as it is.
 */
export function patchSince(root: string, since: string): string {
  const home = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  try {
    // why: a run of boros may not write to the repository; held by "writes nothing to the repository, which a run of boros may only read"
    const env = { ...process.env, GIT_INDEX_FILE: join(home, "index"), GIT_OBJECT_DIRECTORY: home };
    letObjectFolderReadRepository(home, root);
    const fork = git(root, ["merge-base", "HEAD", since]).trim();
    git(root, ["read-tree", "HEAD"], env);
    git(root, ["add", "--all"], env);
    // unobservable: fence: the index of its own holds all that the folder holds, so the patch from the folder is the same one
    return git(root, ["diff", "--cached", ...PLAIN, LINE_BY_LINE, fork], env);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
