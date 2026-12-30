import type { CommitId, FileChangedSince, StreamId } from "@boros/kernel";
import type { ProjectConfig } from "../project/project.ts";
import type { CompareWithApprovedChange } from "./approved-comparison.ts";

export type CandidateAndCommitBefore = Readonly<{ since: CommitId; candidate: CommitId }>;

export interface ReaderOfChanges {
  compareWithApprovedChange: CompareWithApprovedChange;
  pathsChangedBySeal(project: ProjectConfig, stream: StreamId, ask: number): Promise<string[]>;
  filesChangedSince(
    project: ProjectConfig,
    commits: CandidateAndCommitBefore,
  ): Promise<readonly FileChangedSince[]>;
}
