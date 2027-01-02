import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { PutOnTrunkOutcome } from "@boros/application";
import { type CommitId, CommitIdSchema, countAndNameClashingPaths } from "@boros/kernel";
import { exportTree } from "../reading/export.ts";
import {
  askGitAndRefuseCutAnswer,
  type Bound,
  branchRef,
  git,
  gitOutput,
  inside,
  outputInside,
} from "../shared/git.ts";

/**
 * How a rebase that git could not carry out is tried again: how long to wait before each new try,
 * and the way to wait, which a test replaces to say what happens in the meantime.
 */
export type Retries = {
  readonly pausesMs: readonly number[];
  readonly pause: (ms: number) => Promise<unknown>;
};

/**
 * Another git that works on the same branch is done in less than a second, and three more tries
 * tell that from a branch that will not move at all.
 */
export const REBASE_RETRIES: Retries = { pausesMs: [200, 500, 1_000], pause: (ms) => sleep(ms) };

/** What ends each entry when git is asked for a list that a program reads. */
const ENTRY_END = "\0";

/**
 * What is asked about each commit of a stream, a line for each: its name, when it was written and
 * when it was committed, who wrote it, and then its message. No date is ever empty, so the entry
 * of a commit whose author has no name still starts with something.
 */
const AS_WRITTEN = "--format=%H%n%aI%n%cI%n%an%n%ae%n%B%x00";

/** How `git merge-tree` ends when both sides changed the same lines. It ends otherwise when it could not work. */
export const CLASH_STATUS = 1;

const MERGE_NAMING_CLASHING_PATHS = ["merge-tree", "--name-only", "-z", "--no-messages"];

const ATTRIBUTES_FOLDER_PREFIX = "boros-attributes-";
const EVERY_ATTRIBUTES_FILE = ":(glob)**/.gitattributes";

type WrittenCommit = {
  readonly commit: string;
  readonly written: string;
  readonly committed: string;
  readonly name: string;
  readonly email: string;
  readonly message: string;
};

type Clashed = { readonly kind: "clashed"; readonly paths: readonly string[] };

export type ClashWithTrunk = Extract<PutOnTrunkOutcome, { readonly kind: "conflict" }>;

export type SidesOfMerge = { readonly ours: string; readonly theirs: string };

type Merged = { readonly kind: "merged"; readonly tree: string };

type MergeRefused = Clashed | { readonly kind: "nothing_joined" };

type MergeOfSides<Refused> = (
  merging: Bound,
  sides: SidesOfMerge,
  failed: string,
) => Promise<Merged | Refused>;

export async function mergedTree(
  cwd: string,
  bound: Bound | undefined,
  commits: SidesOfMerge,
  failed: string,
): Promise<Merged | Clashed> {
  // Given two commits, git writes the tree of their merge and prints its name, and no more when they do not clash.
  const merged = await git(cwd, [...MERGE_NAMING_CLASHING_PATHS, commits.ours, commits.theirs], bound);
  if (merged.status === CLASH_STATUS) {
    return { kind: "clashed", paths: merged.output.split(ENTRY_END).slice(1, -1) };
  }
  if (!merged.ok) throw new Error(`${failed}. Git said: ${merged.output}`);
  return { kind: "merged", tree: merged.output.replace(ENTRY_END, "") };
}

/**
 * Puts a workspace back on the branch of its stream, with the files of the last commit of that
 * branch and nothing else. boros runs no `git rebase`, but an older boros did, and anyone may: one
 * that stopped midway is given up first. One that failed at its last move leaves the folder on no
 * branch at all, which giving it up does not undo, so the folder is told its branch again. A file
 * that the commit does not hold and the project does not ignore is removed: what a gate left there
 * is no part of the stream. Each of the four may have nothing to do, and none of them is trusted
 * to succeed. Nothing is decided by what they leave: what a stream holds is read from its branch.
 */
export async function backOnBranch(checkout: Bound, branch: string): Promise<void> {
  await inside(checkout, ["rebase", "--abort"]);
  await inside(checkout, ["symbolic-ref", "HEAD", branchRef(branch)]);
  await inside(checkout, ["reset", "--hard", "--quiet"]);
  // Twice forced: a repository that a gate created inside the workspace goes too.
  await inside(checkout, ["clean", "-ffd"]);
}

/**
 * Fails unless a workspace is on the branch of its stream, with the files of the last commit of
 * that branch and nothing else that the project does not ignore. The gates that judge a stream
 * after its branch moved read the folder, and the trunk then takes the commit of the branch: this
 * is what holds the two to be the same. Putting the folder right is not trusted to have worked,
 * as when a file in it could not be written.
 */
export async function mustBeOnBranch(checkout: Bound, branch: string): Promise<void> {
  // The branch on a first line, and after it a line for each file that is not as the commit has it.
  const found = await outputInside(checkout, ["status", "--porcelain", "--branch"]);
  if (found !== `## ${branch}`) {
    throw new Error(`The workspace is not on ${branch} with nothing loose. Git said: ${found}`);
  }
}

export async function listCommitsAsWritten(
  checkout: Bound,
  from: string,
  trunk: string,
): Promise<WrittenCommit[]> {
  const fork = await outputInside(checkout, ["merge-base", from, trunk]);
  const listed = ["log", "--reverse", "--first-parent", AS_WRITTEN, `${fork}..${from}`];
  return (await outputInside(checkout, listed)).split(ENTRY_END).flatMap((entry) => {
    const lines = entry.trim().split("\n");
    const [commit = "", written = "", committed = "", name = "", email = "", ...message] = lines;
    // why: the list ends with an empty entry, which names no commit to make again; held by "leaves a stream with no work at the trunk as it is now, with nothing loose"
    if (commit === "") return [];
    return [{ commit, written, committed, name, email, message: message.join("\n") }];
  });
}

export function makeWrittenCommitAgain(
  checkout: Bound,
  { written, committed, name, email, message }: WrittenCommit,
  { tree, onto }: { readonly tree: string; readonly onto: string },
): Promise<string> {
  const by = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: written };
  const same = ["commit-tree", tree, "-p", onto, "-m", message];
  return gitOutput(checkout.workTree, same, checkout, { ...by, GIT_COMMITTER_DATE: committed });
}

function stopAtAnyClash(merging: Bound, sides: SidesOfMerge, failed: string): Promise<Merged | Clashed> {
  return mergedTree(merging.workTree, merging, sides, failed);
}

/**
 * A commit is the change from its first parent, whatever else it grew from. Git merges it into what
 * was made so far through a commit of that parent which holds the files made so far: the parent is
 * then what both sides are compared with. A commit that leaves those files as they are brings
 * nothing that the trunk does not hold, and is left out.
 *
 * Each new commit says what the one it stands for said, by the same author, and bears both its
 * dates. So the same commits on the same trunk give the same commits, whoever makes them and
 * whenever: a rebase that is done again ends where the first one did.
 */
export async function madeAgain<Refused extends MergeRefused>(
  checkout: Bound,
  from: string,
  trunk: string,
  mergeSides: MergeOfSides<Refused>,
  place: string = trunk,
): Promise<{ readonly kind: "made"; readonly head: string } | Refused> {
  let onto = place;
  let held = await outputInside(checkout, ["rev-parse", `${place}^{tree}`]);
  for (const written of await listCommitsAsWritten(checkout, from, trunk)) {
    const { commit } = written;
    const ours = await outputInside(checkout, ["commit-tree", held, "-p", `${commit}^`, "-m", commit]);
    const failed = `The commit ${commit} could not be made again on ${onto}`;
    const merged = await mergeSides(checkout, { ours, theirs: commit }, failed);
    if (merged.kind !== "merged") return merged;
    if (merged.tree === held) continue;
    onto = await makeWrittenCommitAgain(checkout, written, { tree: merged.tree, onto });
    held = merged.tree;
  }
  return { kind: "made", head: onto };
}

export async function mergeByAttributesOfCommit<Merged>(
  checkout: Bound,
  commit: string,
  merge: (merging: Bound) => Promise<Merged>,
): Promise<Merged> {
  const scratch = await mkdtemp(join(tmpdir(), ATTRIBUTES_FOLDER_PREFIX));
  try {
    const merging = { ...checkout, workTree: `${scratch}/${commit}` };
    // why: with GIT_ATTR_SOURCE a merge-tree older than git 2.43 crashes, and one older than 2.41 reads the attributes of the folder; held by "are the same by a git whose merge crashes when it is told where to read the attributes"
    await exportTree(checkout, commit, merging.workTree, EVERY_ATTRIBUTES_FILE);
    return await merge(merging);
  } finally {
    await rm(scratch, { recursive: true });
  }
}

async function findClashingPathsOfWholeWork(
  checkout: Bound,
  work: string,
  trunk: string,
  pathsOfClashedCommit: readonly string[],
): Promise<readonly string[]> {
  const failed = `The files that clash between the work at ${work} and the trunk at ${trunk} could not be read`;
  // why: the folder holds the attributes of the stream, and a replanting merges by those of the trunk; held by "are told by the attributes of the trunk, which say how a replanting merges each file"
  const whole = await mergeByAttributesOfCommit(checkout, trunk, (merging) =>
    mergedTree(merging.workTree, merging, { ours: trunk, theirs: work }, failed),
  );
  return whole.kind === "clashed" && whole.paths.length > 0 ? whole.paths : pathsOfClashedCommit;
}

export async function findTrunkCommitUnderOwnRebase(
  checkout: Bound,
  { verified, head, trunk }: { readonly verified: CommitId; readonly head: CommitId; readonly trunk: string },
): Promise<CommitId | undefined> {
  const asked = ["merge-base", "--octopus", verified, head, trunk];
  const shared = await askGitAndRefuseCutAnswer(checkout.workTree, asked, checkout);
  if (!shared.ok) return undefined;
  const under = await outputInside(checkout, ["merge-base", head, trunk]);
  // why: the folder holds the files of the new head by now, and the rebase merged by the attributes of the verified commit; held by "is said for a rebase that merged by attributes that the trunk no longer has"
  const again = await mergeByAttributesOfCommit(checkout, verified, (merging) =>
    madeAgain(merging, verified, under, stopAtAnyClash),
  );
  return isDeepStrictEqual(again, { kind: "made", head }) ? CommitIdSchema.parse(under) : undefined;
}

export function answerClash(paths: readonly string[]): ClashWithTrunk {
  const clashing = countAndNameClashingPaths(paths);
  return { kind: "conflict", ...(clashing === undefined ? {} : { clashing }) };
}

export async function makeOwnCommitsAgainOn(
  checkout: Bound,
  { own, since }: { readonly own: CommitId; readonly since: CommitId },
  place: CommitId,
): Promise<{ readonly kind: "made"; readonly head: CommitId } | ClashWithTrunk> {
  // why: the folder holds the attributes of whatever is under the stream now, and the same commits must give the same commit on the same place; held by "merges by the attributes of its own commits, wherever it was before"
  const made = await mergeByAttributesOfCommit(checkout, own, (merging) =>
    madeAgain(merging, own, since, stopAtAnyClash, place),
  );
  if (made.kind === "made") return { kind: "made", head: CommitIdSchema.parse(made.head) };
  // why: compared from where the two lines parted, a stream under it that left the trunk earlier would be told as clashing with what the trunk did since; held by "names only the files of its own commits in a clash with a stream that left the trunk earlier"
  const placeOnSince = ["commit-tree", `${place}^{tree}`, "-p", since, "-m", place];
  const ours = await outputInside(checkout, placeOnSince);
  return answerClash(await findClashingPathsOfWholeWork(checkout, own, ours, made.paths));
}

/**
 * Puts the commits of the branch of a workspace on top of the trunk, and answers `conflict` when
 * they cannot be. A conflict leaves the branch and the folder as they were. Otherwise the folder
 * is put on the branch with nothing loose, which whoever calls this makes sure of.
 *
 * It is not done with `git rebase`, which works in the folder for a while, off the branch, and
 * moves the branch at its end: a boros that dies leaves it running, and what it does then meets
 * what the next boros does. Here the commits are made beside the branch, and the branch goes to
 * them in one move, which git refuses when the branch is not where it was read. Whatever another
 * git does in the meantime, the branch is never put where nobody meant it to be. The folder is
 * made to follow only after that.
 *
 * The move may be refused for two reasons. Another git made the same move first, as the one that a
 * boros started a moment before it died: the branch is on top of the trunk, and there is nothing
 * left to do. Or another git holds the branch, or took it somewhere else: that passes, so it is
 * all done again from where the branch is by then. A move that goes on being refused is an error
 * that says what git said. It is never called a conflict.
 */
export async function rebaseOn(
  checkout: Bound,
  branch: string,
  trunk: string,
  retries: Retries = REBASE_RETRIES,
  refuseToRebase?: (move: { readonly head: string; readonly trunk: string }) => Promise<void>,
): Promise<{ readonly kind: "rebased" } | { readonly kind: "conflict"; readonly paths: readonly string[] }> {
  let said = "";
  // The first try waits for nothing. Each of the others comes after its wait.
  for (const wait of [undefined, ...retries.pausesMs]) {
    if (wait !== undefined) await retries.pause(wait);
    const was = await outputInside(checkout, ["rev-parse", branchRef(branch)]);
    const top = await outputInside(checkout, ["rev-parse", trunk]);
    await refuseToRebase?.({ head: was, trunk: top });
    const made = await madeAgain(checkout, was, top, stopAtAnyClash);
    if (made.kind !== "made") {
      return { kind: "conflict", paths: await findClashingPathsOfWholeWork(checkout, was, top, made.paths) };
    }
    const moved = await inside(checkout, ["update-ref", branchRef(branch), made.head, was]);
    const onTop = ["merge-base", "--is-ancestor", top, branchRef(branch)];
    if (moved.ok || (await inside(checkout, onTop)).ok) {
      await backOnBranch(checkout, branch);
      return { kind: "rebased" };
    }
    said = moved.output;
  }
  throw new Error(
    `The stream could not be put on top of ${trunk}, and not for a conflict. Git said: ${said}`,
  );
}
