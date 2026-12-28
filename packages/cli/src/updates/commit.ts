import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { type CommitId, CommitIdSchema } from "@boros/kernel";

/** The folder that holds this copy of boros, found from this file. */
export const THIS_BOROS = fileURLToPath(new URL(".", import.meta.url));

/** The program that knows which commit a folder is at. Named here so that a test can put another in its place. */
const GIT = "git";

export function commitOf(folder: string = THIS_BOROS, git: string = GIT): CommitId | undefined {
  const asked = spawnSync(git, ["-C", folder, "rev-parse", "HEAD"]);
  // A git that failed, or that is not there, printed nothing that reads as a commit.
  return CommitIdSchema.safeParse(String(asked.stdout).trim()).data;
}
