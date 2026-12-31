import type { ProjectConfig, Workspaces } from "@boros/application";
import { listFilesOfCommit, listMovesInHistory } from "./files-and-moves.ts";
import { findCommitInHistory, listPathsChangedInHistory } from "./trunk-history.ts";
import { readTrunkFile } from "./trunk-reading.ts";

type ReaderOfHeldTrunk = Pick<
  Workspaces,
  "trunkFile" | "listFilesOfTrunk" | "listMovesOldestFirst" | "findCommitOnTrunk" | "listPathsChangedOnTrunk"
>;

export function answerFromHeldTrunk(
  makeRepositoryReady: (project: ProjectConfig) => Promise<void>,
): ReaderOfHeldTrunk {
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
  };
}
