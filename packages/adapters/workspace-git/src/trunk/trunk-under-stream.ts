import type { ProjectConfig } from "@boros/application";
import type { CommitId, StreamId } from "@boros/kernel";
import { branchHead } from "../candidate/checkout.ts";
import { refuseStreamOnOtherStream, wasPutOnOtherStream } from "./heads-of-own-work.ts";
import {
  bringTrunkFromRemote,
  REMOTE_LIMITS,
  type Remote,
  type RemoteReading,
  sendTrunkThatIsAhead,
  type TrunksRead,
} from "./remote.ts";

type TrunkOfProject = {
  readonly project: ProjectConfig;
  readonly repository: string;
  readonly trunk: string;
  readonly remote: Remote | undefined;
  readonly remoteReading: RemoteReading;
};

type StreamUnderMove = TrunkOfProject & {
  readonly stream: StreamId;
  readonly checkout: unknown;
  readonly leftovers: { readonly branch: string };
};

export type TrunkUnderStream = {
  readonly trunk: CommitId;
  readonly onlyFrom: CommitId | undefined;
};

export async function readTrunksAndSendNothing({
  project,
  repository,
  trunk,
  remote,
  remoteReading,
}: TrunkOfProject): Promise<TrunksRead> {
  if (!remote) return { here: await branchHead(repository, trunk) };
  const { retries, troubles } = remoteReading;
  const told = { troubles, project: project.id };
  return bringTrunkFromRemote(repository, trunk, remote, retries, REMOTE_LIMITS, told);
}

export function refuseToTakeOtherStreamAlong(
  { repository, stream, leftovers }: StreamUnderMove,
  move: { readonly head: string; readonly trunk: string },
): Promise<void> {
  return refuseStreamOnOtherStream({ repository, branch: leftovers.branch, stream }, move);
}

export async function readTrunkUnderStreamAlone(
  move: StreamUnderMove,
  leavesTrunkUnsent: boolean,
): Promise<TrunkUnderStream> {
  const { repository, trunk, remote, checkout } = move;
  const ofStream = { repository, branch: move.leftovers.branch };
  const trunks = await readTrunksAndSendNothing(move);
  if (checkout) {
    const head = await branchHead(repository, ofStream.branch);
    await refuseToTakeOtherStreamAlong(move, { head, trunk: trunks.here });
  }
  if (remote && !leavesTrunkUnsent) await sendTrunkThatIsAhead(repository, trunk, remote, trunks);
  const heldByRemote = leavesTrunkUnsent ? trunks.there : trunks.here;
  return { trunk: trunks.here, onlyFrom: (await wasPutOnOtherStream(ofStream)) ? heldByRemote : undefined };
}
