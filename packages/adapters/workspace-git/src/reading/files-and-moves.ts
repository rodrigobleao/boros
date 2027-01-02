import type { FileMove, FilesOfTrunk, ProjectConfig } from "@boros/application";
import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { z } from "zod";
import { gitOutput, trunkOf } from "../shared/git.ts";

const ENTRY_END = "\0";
const START_OF_PATH = "\t";

const HISTORY_AS_THE_TRUNK_TOOK_IT = ["--first-parent", "--reverse"];
const MOVES_ALONE = ["--format=", "--name-status", "--diff-filter=R", "--find-renames"];
const NO_LIMIT_ON_RENAMES = "-l0";

const MOVE = /R\d+\0(?<from>[^\0]+)\0(?<to>[^\0]+)\0/g;
const FileMoveSchema = z.object({ from: z.string(), to: z.string() });

export type AskGitOfRepository = (repository: string, asked: readonly string[]) => Promise<string>;

export async function listFilesOfCommit(
  project: ProjectConfig,
  named?: CommitId,
  askGit: AskGitOfRepository = gitOutput,
): Promise<FilesOfTrunk> {
  const { repository } = project;
  const commit = named ?? CommitIdSchema.parse(await askGit(repository, ["rev-parse", trunkOf(project)]));
  const listed = await askGit(repository, ["ls-tree", "-r", "-z", commit]);
  const entries = listed.split(ENTRY_END).filter((entry) => entry !== "");
  return { commit, paths: entries.map((entry) => entry.slice(entry.indexOf(START_OF_PATH) + 1)) };
}

export async function listMovesInHistory(
  { repository }: ProjectConfig,
  upTo: CommitId,
  askGit: AskGitOfRepository = gitOutput,
): Promise<FileMove[]> {
  const asked = ["log", ...HISTORY_AS_THE_TRUNK_TOOK_IT, "-z", ...MOVES_ALONE, NO_LIMIT_ON_RENAMES, upTo];
  const printed = await askGit(repository, asked);
  return [...printed.matchAll(MOVE)].map(({ groups }) => FileMoveSchema.parse(groups));
}
