import type { CommitId, StreamId } from "@boros/kernel";
import { type CheckOnTrunk, isRedCheck } from "../merge/check-on-trunk.ts";
import type { Application } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";

type CandidateOfWait = {
  readonly candidate: CommitId;
  readonly checksOnTrunk: readonly CheckOnTrunk[];
};

async function findRoundToAwait(
  { workspaces }: Pick<Application, "workspaces">,
  project: ProjectConfig,
  stream: StreamId,
  { candidate, checksOnTrunk }: CandidateOfWait,
): Promise<CommitId | undefined> {
  const offered = await workspaces.findOfferedRound(project, stream, candidate);
  if (offered === undefined) return undefined;
  const under = await workspaces.trunkCommitUnder(project, stream, offered);
  // why: a stream that waited for a red trunk would be judged on it for ever; held by "leaves a round on a red trunk behind, and sends the candidate on the newer one"
  const isTrunkUnderRed = checksOnTrunk.some((check) => isRedCheck(check) && check.trunk === under);
  return isTrunkUnderRed ? undefined : offered;
}

export async function findRoundOrPutOnTrunk(
  app: Pick<Application, "workspaces">,
  project: ProjectConfig,
  stream: StreamId,
  waited: CandidateOfWait,
): Promise<CommitId> {
  const round = await findRoundToAwait(app, project, stream, waited);
  return round ?? app.workspaces.onTrunk(project, stream, waited.candidate);
}
