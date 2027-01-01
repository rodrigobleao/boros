import type { Candidate, ProjectConfig } from "@boros/application";
import { type AddedLine, type CommitId, CommitIdSchema, type EffectId } from "@boros/kernel";
import { candidateOf } from "../candidate/candidate.ts";
import { addedLinesOf, patchBeside, writePatch } from "../reading/patch.ts";
import { type Bound, outputInside, trunkOf } from "../shared/git.ts";
import { readHeadsOfOwnWork } from "./heads-of-own-work.ts";

type CheckoutOfBranch = {
  readonly checkout: Bound;
  readonly project: ProjectConfig;
  readonly branch: string;
};

async function findCommitUnderOwnChange(
  { checkout, project, branch }: CheckoutOfBranch,
  candidate: CommitId,
): Promise<CommitId> {
  const { heads } = await readHeadsOfOwnWork({ repository: project.repository, branch });
  const placesOnOthers = heads.flatMap(({ onOther }) => (onOther ? [onOther.under] : []));
  const nearest = ["merge-base", candidate, trunkOf(project), ...placesOnOthers];
  return CommitIdSchema.parse(await outputInside(checkout, nearest));
}

export async function takeCandidateWithPatch(
  place: CheckoutOfBranch,
  round: EffectId,
  exported: string,
): Promise<Candidate> {
  const { checkout, project, branch } = place;
  const commit = await candidateOf(checkout, project.repository, branch, round);
  const patch = patchBeside(exported);
  await writePatch(checkout, commit, await findCommitUnderOwnChange(place, commit), patch);
  return { commit, patch };
}

export async function listLinesAddedByStream(
  place: CheckoutOfBranch,
  candidate: CommitId,
): Promise<AddedLine[]> {
  return addedLinesOf(place.checkout, candidate, await findCommitUnderOwnChange(place, candidate));
}
