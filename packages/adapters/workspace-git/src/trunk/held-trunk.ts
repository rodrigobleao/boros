import type { ProjectConfig, Workspaces } from "@boros/application";
import { compareWithApprovedCommit } from "../reading/approved-change.ts";
import { listFilesOfCommit, listMovesInHistory } from "../reading/files-and-moves.ts";
import { listFilesChangedSince } from "../reading/files-changed.ts";
import { readJoinedPlacesAgain } from "./joined-clash.ts";
import { listPathsOfLastChanges } from "./last-changes.ts";
import { findCommitInHistory, listPathsChangedInHistory, readTrunkFile } from "./trunk-reading.ts";

type ReaderOfHeldTrunk = Pick<
  Workspaces,
  | "trunkFile"
  | "listFilesOfTrunk"
  | "listMovesOldestFirst"
  | "findCommitOnTrunk"
  | "listPathsChangedOnTrunk"
  | "listPathsOfLastChangesOnTrunk"
>;

type ReaderOfKeptCommits = Pick<
  Workspaces,
  "compareWithApprovedChange" | "filesChangedSince" | "readJoinedPlaces"
>;

type MakeRepositoryReady = (project: ProjectConfig) => Promise<void>;

export function answerFromKeptCommits(makeRepositoryReady: MakeRepositoryReady): ReaderOfKeptCommits {
  return {
    compareWithApprovedChange: (project, commits) =>
      makeRepositoryReady(project).then(() => compareWithApprovedCommit(project, commits)),
    filesChangedSince: (project, commits) =>
      makeRepositoryReady(project).then(() => listFilesChangedSince(project.repository, commits)),
    readJoinedPlaces: (project, joining) =>
      makeRepositoryReady(project).then(() => readJoinedPlacesAgain(project.repository, joining)),
  };
}

export function answerFromHeldTrunk(makeRepositoryReady: MakeRepositoryReady): ReaderOfHeldTrunk {
  return {
    trunkFile: (project, path, commit) =>
      makeRepositoryReady(project).then(() => readTrunkFile(project, path, commit)),
    listFilesOfTrunk: (project, commit) =>
      makeRepositoryReady(project).then(() => listFilesOfCommit(project, commit)),
    listMovesOldestFirst: (project, upTo) =>
      makeRepositoryReady(project).then(() => listMovesInHistory(project, upTo)),
    findCommitOnTrunk: (project, named, trunk) =>
      makeRepositoryReady(project).then(() => findCommitInHistory(project, named, trunk)),
    listPathsChangedOnTrunk: (project, since, trunk) =>
      makeRepositoryReady(project).then(() => listPathsChangedInHistory(project, since, trunk)),
    listPathsOfLastChangesOnTrunk: (project, mostChanges) =>
      makeRepositoryReady(project).then(() => listPathsOfLastChanges(project, mostChanges)),
  };
}
