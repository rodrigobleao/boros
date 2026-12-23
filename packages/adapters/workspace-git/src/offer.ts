import type { CommitId, StreamId } from "@boros/kernel";
import { type Remote, replace } from "./remote.ts";

/** Under this name the remote holds what each stream offers to the checks there. It is no part of any trunk. */
const OFFERED_PREFIX = "boros/checks/";

/** The branch of the remote that holds what a stream offers to its checks. */
export function offeredBranch(stream: StreamId): string {
  return `${OFFERED_PREFIX}${stream}`;
}

/**
 * Takes a candidate of a stream to the remote, on the branch of the stream for checks. That branch
 * is boros's own there and holds one offer at a time: each new one takes the place of the one
 * before, whatever it was.
 */
export async function offerTo(
  repository: string,
  remote: Remote,
  stream: StreamId,
  commit: CommitId,
): Promise<void> {
  const sent = await replace(repository, commit, { ...remote, branch: offeredBranch(stream) });
  if (sent.ok) return;
  throw new Error(`The remote did not take what ${stream} offers to its checks. Git said: ${sent.output}`);
}
