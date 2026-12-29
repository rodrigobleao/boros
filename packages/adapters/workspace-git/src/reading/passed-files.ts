import type { CommitId } from "@boros/kernel";
import { gitOutput } from "../shared/git.ts";

const PASSED_FILES_PREFIX = "refs/boros/passed/";

export function passedFilesRef(branch: string): string {
  return `${PASSED_FILES_PREFIX}${branch}`;
}

export async function isTreeOfPassedFiles(
  repository: string,
  branch: string,
  commit: CommitId,
): Promise<boolean> {
  const passed = ["for-each-ref", "--format=%(tree)", passedFilesRef(branch)];
  const asked = ["rev-parse", `${commit}^{tree}`];
  return (await gitOutput(repository, passed)) === (await gitOutput(repository, asked));
}

export async function keepPassedFiles(repository: string, branch: string, commit: CommitId): Promise<void> {
  await gitOutput(repository, ["update-ref", passedFilesRef(branch), commit]);
}
