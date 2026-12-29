import type { CommitId } from "@boros/kernel";
import { gitOutput } from "../shared/git.ts";

export const REVIEWED_PREFIX = "refs/boros/reviewed/";

export async function keepReviewedCommit(repository: string, commit: CommitId): Promise<void> {
  await gitOutput(repository, ["update-ref", `${REVIEWED_PREFIX}${commit}`, commit]);
}
