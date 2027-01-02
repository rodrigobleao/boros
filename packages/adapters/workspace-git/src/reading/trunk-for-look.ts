import type { FilesAndMovesOfTrunk } from "@boros/application";
import { gitOutput } from "../shared/git.ts";
import { type AskGitOfRepository, listFilesOfCommit, listMovesInHistory } from "./files-and-moves.ts";

const FOLDER_WITH_NO_RECORD_OF_GITS = "/";

const askGitLeavingNoRecord: AskGitOfRepository = (repository, asked) =>
  gitOutput(FOLDER_WITH_NO_RECORD_OF_GITS, ["--git-dir", repository, ...asked]);

export const TRUNK_FOR_LOOK: FilesAndMovesOfTrunk = {
  listFilesOfTrunk: (project, commit) => listFilesOfCommit(project, commit, askGitLeavingNoRecord),
  listMovesOldestFirst: (project, upTo) => listMovesInHistory(project, upTo, askGitLeavingNoRecord),
};
