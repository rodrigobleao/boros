import type { ProjectConfig } from "@boros/application";
import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { branchHead, isAncestor } from "../candidate/checkout.ts";
import { pathsChangedBetween } from "../reading/changes.ts";
import { askGitAndRefuseCutAnswer, gitOutput, trunkOf } from "../shared/git.ts";
import { followRemote, REMOTE_LIMITS, type Remote, type RemoteReading, remoteOf } from "./remote.ts";

const REGULAR_FILE_ENTRY = /100\d{3} (.+)/;
const COMMIT_ID_OR_ITS_START = /^[0-9a-f]{7,40}$/;

export function followRemoteOfProject(
  project: ProjectConfig,
  remote: Remote,
  reading: RemoteReading,
): Promise<void> {
  const told = { troubles: reading.troubles, project: project.id };
  return followRemote(project.repository, project.trunk, remote, reading.retries, REMOTE_LIMITS, told);
}

export async function readTrunkHead(project: ProjectConfig, reading: RemoteReading): Promise<CommitId> {
  const remote = remoteOf(project);
  if (remote) await followRemoteOfProject(project, remote, reading);
  return branchHead(project.repository, project.trunk);
}

function isPlainPathFromTop(path: string): boolean {
  return !path.split("/").some((part) => ["", ".", ".."].includes(part));
}

async function readWholeTextOfBlob(repository: string, blob: string): Promise<string> {
  const emptyTree = await gitOutput(repository, ["hash-object", "-t", "tree", "/dev/null"]);
  // why: what git prints is trimmed at both ends, so the text is printed between two trees that hold nothing; held by "answers the text exactly as the commit holds it, blank ends and all"
  const printed = await gitOutput(repository, ["show", emptyTree, blob, emptyTree]);
  return printed.slice(`tree ${emptyTree}\n\n`.length, -`\ntree ${emptyTree}`.length);
}

export async function readTrunkFile(
  project: ProjectConfig,
  path: string,
  commit?: CommitId,
): Promise<string | undefined> {
  if (!isPlainPathFromTop(path)) return undefined;
  const { repository } = project;
  const entry = await gitOutput(repository, [
    "ls-tree",
    "--format=%(objectmode) %(objectname)",
    commit ?? trunkOf(project),
    `:(literal)${path}`,
  ]);
  const blob = REGULAR_FILE_ENTRY.exec(entry)?.[1];
  return blob === undefined ? undefined : readWholeTextOfBlob(repository, blob);
}

export async function findCommitInHistory(
  { repository }: ProjectConfig,
  named: string,
  tip: CommitId,
): Promise<CommitId | undefined> {
  if (!COMMIT_ID_OR_ITS_START.test(named)) return undefined;
  const { output } = await askGitAndRefuseCutAnswer(repository, ["rev-parse", `${named}^{commit}`]);
  return (await isAncestor(repository, output, tip)) ? CommitIdSchema.parse(output) : undefined;
}

export async function listPathsChangedInHistory(
  { repository }: ProjectConfig,
  since: CommitId,
  tip: CommitId,
): Promise<string[] | undefined> {
  if (!(await isAncestor(repository, since, tip))) return undefined;
  return pathsChangedBetween(repository, since, tip);
}
