import type { CommitId, StreamId } from "@boros/kernel";
import { forget, treeKept } from "./candidate.ts";
import { commitWhereCheckoutLeftTrunk, headOf } from "./checkout.ts";
import { type Bound, git, gitOutput, outputInside } from "./git.ts";
import { ownMark } from "./seal-message.ts";

export const ENTRY_END = "\0";

export const COMMIT_ID_AND_MESSAGE_ENDED_BY_ZERO_BYTE = "--format=%H%n%B%x00";

/** Where the commit of a step goes, and what it says. */
export type Sealing = {
  readonly branch: string;
  /** The commit that the one of the step goes on top of. */
  readonly base: string;
  readonly message: string;
};

/**
 * Where the repository keeps the mark of a seal that left no commit, one for each branch. Outside
 * the branches, so that no stream and no command about branches takes it for one.
 */
const MARK_PREFIX = "refs/boros/sealed/";

/** The name under which the mark of a branch is kept. */
export function sealedRef(branch: string): string {
  return `${MARK_PREFIX}${branch}`;
}

/**
 * The mark that is kept of a branch: the commit it stands on, and the lines of its message. A step
 * that changed nothing has no commit to say that it was sealed, so a commit that is part of no
 * branch says it: it stands on the commit where the step ended, and bears the message that the
 * commit of the step would have borne. With no mark kept, it stands on nothing and says nothing.
 */
async function markOf(repository: string, branch: string) {
  const asked = ["for-each-ref", "--format=%(parent)%0a%(contents)", sealedRef(branch)];
  const [on, ...message] = (await gitOutput(repository, asked)).split("\n");
  return { on, message };
}

/**
 * Whether the last seal of a branch left no commit on it: the mark of that seal stands on the
 * commit that the branch is at.
 */
export async function sealedNothing(repository: string, branch: string, head: string): Promise<boolean> {
  return (await markOf(repository, branch)).on === head;
}

/** Forgets the mark that is kept of a branch. There may be none: it may be asked twice. */
export async function forgetSealed(repository: string, branch: string): Promise<void> {
  await git(repository, ["update-ref", "-d", sealedRef(branch)]);
}

export type StepOfStream = { readonly trunk: string; readonly stream: StreamId; readonly step: number };

type SealedCommit = { readonly id: string; readonly isOfStep: boolean };

function markOfStep({ stream, step }: Pick<StepOfStream, "stream" | "step">): string {
  return `${ownMark(stream)}step ${step} `;
}

async function listSealedCommitsNewestFirst(checkout: Bound, asked: StepOfStream) {
  const fork = await commitWhereCheckoutLeftTrunk(checkout, asked.trunk);
  const listed = ["log", "--first-parent", COMMIT_ID_AND_MESSAGE_ENDED_BY_ZERO_BYTE, `${fork}..HEAD`];
  const commits = (await outputInside(checkout, listed)).split(ENTRY_END);
  const sealed = commits.flatMap((commit): SealedCommit[] => {
    const [id = "", ...message] = commit.trim().split("\n");
    const marks = message.filter((line) => line.startsWith(ownMark(asked.stream)));
    if (marks.length === 0) return [];
    return [{ id, isOfStep: marks.every((line) => line.startsWith(markOfStep(asked))) }];
  });
  return { fork, sealed };
}

export async function baseOfStepCommit(
  checkout: Bound,
  trunk: string,
  stream: StreamId,
  step: number,
): Promise<string> {
  const { fork, sealed } = await listSealedCommitsNewestFirst(checkout, { trunk, stream, step });
  return sealed.find(({ isOfStep }) => !isOfStep)?.id ?? fork;
}

export async function findCommitOfStep(
  checkout: Bound,
  asked: StepOfStream,
): Promise<{ readonly base: string; readonly commit: string } | undefined> {
  const { fork, sealed } = await listSealedCommitsNewestFirst(checkout, asked);
  const newest = sealed.findIndex(({ isOfStep }) => isOfStep);
  const found = sealed[newest];
  if (found === undefined) return undefined;
  const before = sealed.slice(newest).find(({ isOfStep }) => !isOfStep);
  return { base: before?.id ?? fork, commit: found.id };
}

export async function didStepSealNothing(
  repository: string,
  branch: string,
  sealed: Pick<StepOfStream, "stream" | "step">,
): Promise<boolean> {
  const { message } = await markOf(repository, branch);
  return message.some((line) => line.startsWith(markOfStep(sealed)));
}

/**
 * Whether the seal that a line names was already made: its line is in the message of the last
 * commit of the branch, or in the mark that is kept, when the step changed nothing. The mark counts
 * only while the branch is on the commit that the mark stands on. Once the branch is elsewhere,
 * the step that ended there is behind it, and the mark says nothing of where the branch is now.
 */
export async function isSealed(
  checkout: Bound,
  repository: string,
  branch: string,
  trailer: string,
): Promise<boolean> {
  // The last commit as git keeps it: what it stands on, who made it, and then its message.
  const last = await outputInside(checkout, ["cat-file", "commit", "HEAD"]);
  if (last.split("\n").includes(trailer)) return true;
  const mark = await markOf(repository, branch);
  return mark.message.includes(trailer) && mark.on === (await headOf(checkout));
}

/**
 * Leaves a workspace whose step is sealed holding that commit and nothing else, forgets the
 * candidate of the step, and answers the commit. What was written in the workspace after the
 * candidate was taken is no part of the work: a change to a file of the commit is undone, and a
 * file that the commit does not hold is removed. What the project ignores stays, such as the
 * packages that were installed there, the way a workspace that is prepared keeps it.
 *
 * A mark that does not stand on the commit the branch is at is forgotten too: it is the one of an
 * earlier step, and the branch has moved on.
 *
 * A seal that finds its step sealed already does this too, so a boros that died right after the
 * branch moved ends the same.
 */
export async function settled(checkout: Bound, repository: string, branch: string): Promise<CommitId> {
  await outputInside(checkout, ["reset", "--hard"]);
  // Twice forced: a repository that a gate created inside the workspace goes too.
  await outputInside(checkout, ["clean", "-ffd"]);
  await forget(repository, branch);
  const head = await headOf(checkout);
  if ((await markOf(repository, branch)).on !== head) await forgetSealed(repository, branch);
  return head;
}

/**
 * Makes the one commit of a step and puts the branch of the workspace on it. The commit holds the
 * candidate that the last round of gates took, so it is what the gates were shown and nothing
 * else. With no candidate kept, as for a step that no round of gates came before, it holds what
 * the workspace holds now, worked out the same way a candidate is.
 *
 * The commit is made beside the branch, and the branch goes to it in one move, with the index and
 * without the files. A boros that dies before that move left nothing done, and one that dies after
 * it left the step committed: there is no moment in between. Only then is what the workspace holds
 * beyond the commit thrown away. The files are not moved with the branch, so that a file which the
 * project ignores is never taken for one that the commit lost.
 *
 * A step that changes nothing gets no commit on its branch: the branch ends where the step began,
 * and the commit stays beside it as the mark of the seal. Asked again, the seal finds the mark and
 * commits nothing, whatever the workspace holds by then.
 *
 * The commit is kept as the mark either way, once the branch is where the step ends, so that there
 * is one way through here. For a step that changed nothing, that is the move that seals it. For any
 * other, the branch has left the commit that the mark stands on: the mark says nothing, and leaving
 * the workspace as a seal does forgets it. Kept before the branch moved, it would say that the step
 * was sealed where it began, to a boros that died in between and asked again.
 */
export async function sealOn(checkout: Bound, repository: string, sealing: Sealing): Promise<CommitId> {
  const { branch, base, message } = sealing;
  const tree = await treeKept(checkout, repository, branch);
  const unchanged = tree === (await gitOutput(repository, ["rev-parse", `${base}^{tree}`]));
  const made = await gitOutput(repository, ["commit-tree", tree, "-p", base, "-m", message]);
  await outputInside(checkout, ["reset", unchanged ? base : made]);
  await gitOutput(repository, ["update-ref", sealedRef(branch), made]);
  return settled(checkout, repository, branch);
}
