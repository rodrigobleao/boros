import type { CommitId, StreamId } from "@boros/kernel";
import type { ProjectConfig } from "../project/project.ts";

export type EntryOfTrunk = {
  readonly commit: CommitId;
  readonly title: string;
  readonly paths: readonly string[];
};

export type FilesOfTrunk = {
  readonly commit: CommitId;
  readonly paths: readonly string[];
};

export type FileMove = { readonly from: string; readonly to: string };

export type ComparisonWithTrunk =
  | { readonly kind: "nothing-to-compare-from" }
  | {
      readonly kind: "compared";
      readonly from: CommitId;
      readonly to: CommitId;
      readonly entries: readonly EntryOfTrunk[];
      readonly pathsOfStream: readonly string[];
    };

export interface ReaderOfTrunk {
  trunkHead(project: ProjectConfig): Promise<CommitId>;
  trunkFile(project: ProjectConfig, path: string, commit?: CommitId): Promise<string | undefined>;
  listFilesOfTrunk(project: ProjectConfig, commit?: CommitId): Promise<FilesOfTrunk>;
  listMovesOldestFirst(project: ProjectConfig, upTo: CommitId): Promise<readonly FileMove[]>;
  findCommitOnTrunk(project: ProjectConfig, named: string, trunk: CommitId): Promise<CommitId | undefined>;
  listPathsChangedOnTrunk(
    project: ProjectConfig,
    since: CommitId,
    trunk: CommitId,
  ): Promise<readonly string[] | undefined>;
  compareWithTrunk(
    project: ProjectConfig,
    stream: StreamId,
    knownCommitsOfTrunk: readonly CommitId[],
  ): Promise<ComparisonWithTrunk>;
  listPathsOfLastChangesOnTrunk(
    project: ProjectConfig,
    mostChanges: number,
  ): Promise<readonly (readonly string[])[]>;
}
