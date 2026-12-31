import type { ComparisonWithTrunk, EntryOfTrunk } from "@boros/application";
import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { headOf } from "../candidate/checkout.ts";
import { shelfRef } from "../candidate/shelf.ts";
import { type Bound, branchRef, git, gitOutput, outputInside } from "../shared/git.ts";
import { moveRef } from "./put-work-on-trunk.ts";

const ENTRY_END = "\0";

const STATUS_OF_NO = 1;

const STATUS_BEFORE_PATH = "?? ";

type PlaceOfWork = {
  readonly repository: string;
  readonly branch: string;
  readonly checkout: Bound | undefined;
};

type Work = { readonly tip: CommitId; readonly folder: Bound | undefined };

async function findWorkOfStream({ repository, branch, checkout }: PlaceOfWork): Promise<Work | undefined> {
  for (const name of [moveRef(branch), shelfRef(branch), branchRef(branch)]) {
    const tip = await gitOutput(repository, ["for-each-ref", "--format=%(objectname)", name]);
    // why: what is left of the folder of a shelved stream is half removed, and its missing files are no work; held by "reads the shelf alone while part of the folder is still there"
    const folder = name === branchRef(branch) ? checkout : undefined;
    if (tip !== "") return { tip: CommitIdSchema.parse(tip), folder };
  }
  return undefined;
}

async function outputUnlessGitSaysNo(
  repository: string,
  question: readonly string[],
): Promise<string | undefined> {
  const answer = await git(repository, question);
  if (answer.ok) return answer.output;
  if (answer.status === STATUS_OF_NO) return undefined;
  throw new Error(`git ${question.join(" ")} could not tell in ${repository}. Git said: ${answer.output}`);
}

async function listTrunkCommitsUnderWork(
  repository: string,
  tip: CommitId,
  trunk: CommitId,
): Promise<CommitId[]> {
  const shared = await outputUnlessGitSaysNo(repository, ["merge-base", "--all", tip, trunk]);
  return shared === undefined ? [] : shared.split("\n").map((commit) => CommitIdSchema.parse(commit));
}

async function isCommitBefore(repository: string, commit: CommitId, later: CommitId): Promise<boolean> {
  const question = ["merge-base", "--is-ancestor", commit, later];
  return (await outputUnlessGitSaysNo(repository, question)) !== undefined;
}

async function isHeldInHistory(repository: string, commit: CommitId, trunk: CommitId): Promise<boolean> {
  // why: asked of a commit that the repository lacks, git fails as it does when it cannot work; held by "has nothing to compare from when the trunk no longer holds the commit it would start from"
  const isThere = (await outputUnlessGitSaysNo(repository, ["cat-file", "-e", commit])) !== undefined;
  return isThere && isCommitBefore(repository, commit, trunk);
}

async function listHeldInHistory(
  repository: string,
  commits: readonly CommitId[],
  trunk: CommitId,
): Promise<CommitId[]> {
  const held: CommitId[] = [];
  for (const commit of commits) if (await isHeldInHistory(repository, commit, trunk)) held.push(commit);
  return held;
}

async function findLatestCommit(repository: string, commits: readonly CommitId[]): Promise<CommitId> {
  // why: of two commits of one second on two sides of a merge, git takes the one it is given first; held by "starts from one commit of two sides that the trunk joined, in whatever order they are given"
  const inOneOrder = commits.toSorted();
  const asked = ["rev-list", "--topo-order", "--max-count=1", ...inOneOrder];
  return CommitIdSchema.parse(await gitOutput(repository, asked));
}

async function listPathsOfCommit(repository: string, commit: CommitId): Promise<string[]> {
  // why: compared with its first parent alone, a merge would bring back all that its other side already held; held by "says of a merge only what the merge itself changed"
  const ofMergeItself = "-c";
  const asked = ["diff-tree", "--root", "-r", ofMergeItself, "--name-only", "-z"];
  const [, ...paths] = (await gitOutput(repository, [...asked, commit])).split(ENTRY_END);
  return paths.filter((path) => path !== "");
}

async function listCommitsAfter(
  repository: string,
  known: readonly CommitId[],
  tips: readonly CommitId[],
): Promise<EntryOfTrunk[]> {
  const asked = ["log", "--reverse", "--topo-order", "--format=%H %s", ...tips, "--not", ...known];
  const lines = (await gitOutput(repository, asked)).split("\n").filter((line) => line !== "");
  const entries: EntryOfTrunk[] = [];
  for (const line of lines) {
    const [id, ...title] = line.split(" ");
    const commit = CommitIdSchema.parse(id);
    entries.push({ commit, title: title.join(" "), paths: await listPathsOfCommit(repository, commit) });
  }
  return entries;
}

async function listLoosePaths(folder: Bound): Promise<string[]> {
  // why: git writes down again what it knows of the files that it compares, and a run may be at work there; held by "leaves what git knows of the folder as it was"
  const readingOnly = "--no-optional-locks";
  const asked = ["status", "--branch", "-z", "--no-renames", "--untracked-files=all"];
  const [, ...loose] = (await outputInside(folder, [readingOnly, ...asked])).split(ENTRY_END);
  return loose.filter((entry) => entry !== "").map((entry) => entry.slice(STATUS_BEFORE_PATH.length));
}

async function listPathsOfWork(repository: string, work: Work, trunk: CommitId): Promise<string[]> {
  const { tip, folder } = work;
  const tips = folder ? [tip, await headOf(folder)] : [tip];
  const commits = await listCommitsAfter(repository, [trunk], tips);
  const loose = folder ? await listLoosePaths(folder) : [];
  return [...new Set([...commits.flatMap(({ paths }) => paths), ...loose])].sort();
}

export async function compareWorkWithTrunk(
  place: PlaceOfWork,
  known: readonly CommitId[],
  trunk: CommitId,
): Promise<ComparisonWithTrunk> {
  const { repository } = place;
  const work = await findWorkOfStream(place);
  const under = work ? await listTrunkCommitsUnderWork(repository, work.tip, trunk) : [];
  const starts = await listHeldInHistory(repository, [...known, ...under], trunk);
  if (starts.length === 0) return { kind: "nothing-to-compare-from" };
  const from = await findLatestCommit(repository, starts);
  const entries = await listCommitsAfter(repository, starts, [trunk]);
  const pathsOfStream = work ? await listPathsOfWork(repository, work, trunk) : [];
  return { kind: "compared", from, to: trunk, entries, pathsOfStream };
}
