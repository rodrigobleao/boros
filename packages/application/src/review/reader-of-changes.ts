import type { CommitId, FileChangedSince, StreamId } from "@boros/kernel";
import type { LinesAroundPlace, TextsOfJoinedPlace } from "../merge/joined-place.ts";
import type { WorkJoinedOnTrunk } from "../merge/way-onto-trunk.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { CompareWithApprovedChange } from "./approved-comparison.ts";

export type CandidateAndCommitBefore = Readonly<{ since: CommitId; candidate: CommitId }>;

export type CommitsOfJoining = Omit<WorkJoinedOnTrunk, "files">;

export type JoinedPlaceInFile = TextsOfJoinedPlace &
  LinesAroundPlace &
  Readonly<{ path: string; line: number }>;

export type SubjectOfCommit = Readonly<{ kind: "text"; text: string }> | Readonly<{ kind: "unreadable" }>;

export type FileThatWasJoined = Readonly<{
  path: string;
  commitsOfTrunk: number;
  newestSubjects: readonly SubjectOfCommit[];
}>;

export type WhatJoiningDid = Readonly<{
  places: readonly JoinedPlaceInFile[];
  files: readonly FileThatWasJoined[];
}>;

export interface ReaderOfChanges {
  compareWithApprovedChange: CompareWithApprovedChange;
  pathsChangedBySeal(project: ProjectConfig, stream: StreamId, ask: number): Promise<string[]>;
  filesChangedSince(
    project: ProjectConfig,
    commits: CandidateAndCommitBefore,
  ): Promise<readonly FileChangedSince[]>;
  readJoinedPlaces(project: ProjectConfig, joining: CommitsOfJoining): Promise<WhatJoiningDid>;
}
