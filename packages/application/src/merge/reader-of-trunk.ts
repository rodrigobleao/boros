import type { CommitId } from "@boros/kernel";
import type { ProjectConfig } from "../project/project.ts";

export interface ReaderOfTrunk {
  trunkHead(project: ProjectConfig): Promise<CommitId>;
  trunkFile(project: ProjectConfig, path: string, commit?: CommitId): Promise<string | undefined>;
  findCommitOnTrunk(project: ProjectConfig, named: string, trunk: CommitId): Promise<CommitId | undefined>;
  listPathsChangedOnTrunk(
    project: ProjectConfig,
    since: CommitId,
    trunk: CommitId,
  ): Promise<readonly string[] | undefined>;
  listPathsOfLastChangesOnTrunk(
    project: ProjectConfig,
    mostChanges: number,
  ): Promise<readonly (readonly string[])[]>;
}
