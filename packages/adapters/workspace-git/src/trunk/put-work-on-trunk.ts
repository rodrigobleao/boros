import type { ProjectConfig } from "@boros/application";
import type { CommitId } from "@boros/kernel";
import { candidateRef, heldBy } from "../candidate/candidate.ts";
import { branchHead, isAncestor } from "../candidate/checkout.ts";
import { moveMarkOfEmptySeal } from "../candidate/mark-of-seal.ts";
import {
  forgetMarked,
  listMarkedPathsStillHoldingMarks,
  markedRecord,
  recordMarked,
  recordMarkedNamedIn,
  writeLineNamingMarked,
} from "../reading/marks.ts";
import { askGitAndRefuseCutAnswer, type Bound, branchRef, gitOutput, outputInside } from "../shared/git.ts";
import type { queueOperationsByRepository } from "../shared/repository-turns.ts";
import { mergeLeavingMarks, type PlaceOfChange } from "./merge-with-marks.ts";
import { listCommitsAsWritten, makeWrittenCommitAgain, mergeByAttributesOfCommit } from "./rebase.ts";

const MOVE_PREFIX = "refs/boros/put-on-trunk/";

type WorkOfStream = { readonly head: CommitId; readonly loose: string };

type WorkOnTrunk = { readonly head: string; readonly tree: string; readonly clashing: readonly string[] };

type InTurn = ReturnType<typeof queueOperationsByRepository>;

export type PlaceOfStream = {
  readonly checkout: Bound;
  readonly project: Pick<ProjectConfig, "repository" | "generated">;
  readonly branch: string;
};

export function moveRef(branch: string): string {
  return `${MOVE_PREFIX}${branch}`;
}

async function commitLooseWork(checkout: Bound, branch: string): Promise<string> {
  // why: a folder that a git left on the trunk, off the branch, holds none of the steps, and that is no work that takes them away; held by "takes a folder that was left on the trunk, off the branch, for no work of the stream"
  const under = await outputInside(checkout, ["merge-base", "HEAD", branchRef(branch)]);
  const made = ["commit-tree", await heldBy(checkout), "-p", under, "-m", `The loose work of ${branch}`];
  return outputInside(checkout, made);
}

function makeWorkAgainOnTrunk(
  { checkout, project }: PlaceOfStream,
  { head, loose }: WorkOfStream,
  trunk: CommitId,
): Promise<WorkOnTrunk> {
  return mergeByAttributesOfCommit(checkout, trunk, async (merging) => {
    const clashing = new Set<string>();
    let onto: string = trunk;
    let held = await outputInside(merging, ["rev-parse", `${trunk}^{tree}`]);
    // why: put on top of a file that holds marks, a later change of the same lines would leave marks inside marks, so it is all compared again from before the clash; held by "leaves one pair of marks in a file that two steps and the loose work changed after the trunk did"
    let beforeClash: PlaceOfChange | undefined;
    const putOnTop = async (commit: string): Promise<string> => {
      const place = beforeClash ?? { base: `${commit}^`, held };
      const merged = await mergeLeavingMarks(merging, place, commit, project.generated);
      beforeClash = merged.clashing.length > 0 ? place : undefined;
      for (const path of merged.clashing) if (!project.generated.includes(path)) clashing.add(path);
      return merged.tree;
    };
    for (const written of await listCommitsAsWritten(merging, head, trunk)) {
      const tree = await putOnTop(written.commit);
      if (tree !== held) onto = await makeWrittenCommitAgain(merging, written, { tree, onto });
      held = tree;
    }
    return { tree: await putOnTop(loose), head: onto, clashing: [...clashing] };
  });
}

export function putWorkOnTrunk(place: PlaceOfStream, trunk: CommitId, inTurn: InTurn): Promise<void> {
  return inTurn(place.project.repository, () => moveWorkOntoTrunk(place, trunk));
}

async function moveWorkOntoTrunk(place: PlaceOfStream, trunk: CommitId): Promise<void> {
  const { checkout, project, branch } = place;
  const head = await branchHead(project.repository, branch);
  if (await isAncestor(project.repository, trunk, head)) return;
  const loose = await commitLooseWork(checkout, branch);
  const made = await makeWorkAgainOnTrunk(place, { head, loose }, trunk);
  // why: marks that nobody settled yet go along with the work, in a file that need not clash again; held by "still names the marks that nobody settled when the trunk moves again elsewhere"
  const marked = new Set([...((await markedRecord(checkout)) ?? []), ...made.clashing]);
  const parents = [made.head, loose, head].flatMap((parent) => ["-p", parent]);
  const said = ["-m", `The work of ${branch} on top of ${trunk}`, "-m", writeLineNamingMarked([...marked])];
  const move = await outputInside(checkout, ["commit-tree", made.tree, ...parents, ...said]);
  await outputInside(checkout, ["update-ref", moveRef(branch), move]);
  await endMoveOntoTrunk(place);
}

export async function endMoveLeftHalfDone(place: PlaceOfStream, inTurn: InTurn): Promise<Bound> {
  const { repository } = place.project;
  const isMoving = (await gitOutput(repository, ["for-each-ref", moveRef(place.branch)])) !== "";
  if (isMoving) await inTurn(repository, () => endMoveOntoTrunk(place));
  return place.checkout;
}

async function endMoveOntoTrunk({ checkout, project, branch }: PlaceOfStream): Promise<void> {
  const { repository } = project;
  const asked = ["for-each-ref", "--format=%(objectname)%0a%(parent)%0a%(contents)", moveRef(branch)];
  const [move = "", parents = "", ...message] = (await gitOutput(repository, asked)).split("\n");
  if (move === "") return;
  const [to = "", loose = "", from = ""] = parents.split(" ");
  if ((await branchHead(repository, branch)) !== to) {
    await gitOutput(repository, ["update-ref", branchRef(branch), to, from]);
  }
  await outputInside(checkout, ["symbolic-ref", "HEAD", branchRef(branch)]);
  // why: git takes away only the files that its index names, and those nobody added are named by the commit of the loose work alone; held by "takes a new file away from where it was when the trunk moved the folder that it is in"
  await outputInside(checkout, ["read-tree", "--reset", loose]);
  await outputInside(checkout, ["read-tree", "--reset", "-u", move]);
  await outputInside(checkout, ["reset"]);
  await recordMarkedNamedIn(checkout, message);
  await moveMarkOfEmptySeal(repository, branch, { from, to });
  // why: a seal commits the candidate that is kept, and this one holds the files of the older trunk; held by "seals what the folder holds on the newer trunk, and not the candidate that was taken before"
  await gitOutput(repository, ["update-ref", "-d", candidateRef(branch)]);
  await gitOutput(repository, ["update-ref", "-d", moveRef(branch)]);
}

export async function forgetMarksNotCommitted(checkout: Bound, trunk: string): Promise<void> {
  const asked = ["merge-base", "--is-ancestor", "HEAD", trunk];
  const isAllInTrunk = (await askGitAndRefuseCutAnswer(checkout.workTree, asked, checkout)).ok;
  const committed = isAllInTrunk ? [] : await listMarkedPathsStillHoldingMarks(checkout);
  // why: a step that clashed is sealed with its marks, and forgotten they would enter the trunk; held by "holds the work of every sealed step once its workspace is made ready again, and still names the marks that a sealed step holds"
  if (committed.length === 0) await forgetMarked(checkout);
  else await recordMarked(checkout, committed);
}
