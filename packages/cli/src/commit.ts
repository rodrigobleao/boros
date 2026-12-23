import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CommitIdSchema } from "@boros/kernel";

/** The folder that holds this copy of boros, found from this file. */
const THIS_BOROS = fileURLToPath(new URL(".", import.meta.url));

/** The program that knows which commit a folder is at. Named here so that a test can put another in its place. */
const GIT = "git";

/**
 * The commit that the code in a folder is at, asked of git once, when boros starts to serve: the
 * folder of this copy of boros, unless another is given. Nothing when the folder is no checkout,
 * or git is not there or does not answer a commit. It is the commit that was checked out: files
 * that were changed since and not committed are not told by it.
 */
export function commitOf(folder: string = THIS_BOROS, git: string = GIT): string | undefined {
  const asked = spawnSync(git, ["-C", folder, "rev-parse", "HEAD"], { encoding: "utf8" });
  // A git that failed, or that is not there, printed nothing that reads as a commit.
  const commit = CommitIdSchema.safeParse(String(asked.stdout).trim());
  return commit.success ? commit.data : undefined;
}
