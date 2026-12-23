import { rm } from "node:fs/promises";
import { join } from "node:path";
import { type CommitId, CommitIdSchema, type EffectId } from "@boros/kernel";
import { headOf } from "./checkout.ts";
import { INDEX_VARIABLE } from "./export.ts";
import { type Bound, git, gitOutput, outputInside } from "./git.ts";

/**
 * Where the repository keeps the candidate of each stream: one for each, the newest. Outside the
 * branches, so that no stream and no command about branches takes it for one.
 */
const KEPT_PREFIX = "refs/boros/candidate/";

/** The line that names the round of gates in the message of the candidate that the round took. */
const ROUND_TRAILER = "Boros-Round";

/** The index in which a candidate is worked out, in the data that git keeps of the workspace: one for each stream. */
const INDEX_FILE = "candidate.index";

/** The lock that git holds beside an index while it writes it. A git that was killed leaves it behind. */
const LOCK_SUFFIX = ".lock";

/** The name under which the candidate of a branch is kept. */
export function candidateRef(branch: string): string {
  return `${KEPT_PREFIX}${branch}`;
}

/**
 * What a workspace holds now, as the tree that sealing would commit: with what is new, and without
 * what is gone or ignored. It is the one place that reads the files of a workspace for a commit.
 *
 * It is worked out in an index of its own, which starts from the last commit like the one of the
 * workspace does, so a file that the project ignores and still tracks is there as it would be in
 * the commit. The index of the workspace, its files and its branch are left as they are.
 */
export async function heldBy(checkout: Bound): Promise<string> {
  const index = join(checkout.gitDir, INDEX_FILE);
  const own = { [INDEX_VARIABLE]: index };
  // One process works on a data folder at a time, so a lock that is there belongs to nobody.
  await rm(`${index}${LOCK_SUFFIX}`, { force: true });
  await gitOutput(checkout.workTree, ["read-tree", "HEAD"], checkout, own);
  await gitOutput(checkout.workTree, ["add", "--all"], checkout, own);
  const tree = await gitOutput(checkout.workTree, ["write-tree"], checkout, own);
  await rm(index);
  return tree;
}

/**
 * The candidate of a round of gates: a commit of what the workspace holds now, on top of the last
 * commit of its branch and part of no branch, kept by the repository under the name of the
 * candidate of that branch. It takes the place of the one that was kept before.
 *
 * Its message names the round. A round that asks again, as after a crash, finds its name there and
 * gets the candidate that is kept, whatever the workspace holds by then. The commit bears the date
 * of the last commit of the branch, so the same work in the same round is the same commit.
 */
export async function candidateOf(
  checkout: Bound,
  repository: string,
  branch: string,
  round: EffectId,
): Promise<CommitId> {
  const kept = candidateRef(branch);
  const named = `${ROUND_TRAILER}: ${round}`;
  // The commit that is kept, and under it the lines of its message. Nothing when none is kept.
  const asked = ["for-each-ref", "--format=%(objectname)%0a%(contents)", kept];
  const [before, ...message] = (await gitOutput(repository, asked)).split("\n");
  if (message.includes(named)) return CommitIdSchema.parse(before);
  const tree = await heldBy(checkout);
  const head = await headOf(checkout);
  // unobservable: given the dates of every commit, git takes the first one, which is the last commit's
  const when = await outputInside(checkout, ["log", "-1", "--format=%cI"]);
  const dated = { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when };
  const made = ["commit-tree", tree, "-p", head, "-m", `The candidate of ${branch}\n\n${named}`];
  const commit = CommitIdSchema.parse(await gitOutput(repository, made, undefined, dated));
  await gitOutput(repository, ["update-ref", kept, commit]);
  return commit;
}

/** Forgets the candidate that is kept of a branch. There may be none: it may be asked twice. */
export async function forget(repository: string, branch: string): Promise<void> {
  await git(repository, ["update-ref", "-d", candidateRef(branch)]);
}
