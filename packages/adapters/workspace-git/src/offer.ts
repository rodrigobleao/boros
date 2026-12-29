import type { ProjectConfig } from "@boros/application";
import type { CommitId, EffectId, StreamId } from "@boros/kernel";
import { makeCommitWithDatesOf } from "./on-trunk.ts";
import { remoteOf, replace } from "./remote.ts";

/** Under this name the remote holds what each stream offers to the checks there. It is no part of any trunk. */
const OFFERED_PREFIX = "boros/checks/";

// why: a name that a stream may have would take the place of what that stream offers; held by "is on a branch that no stream can have"
const OFFERED_TRUNK_BRANCH = `${OFFERED_PREFIX}+trunk`;

/** The branch of the remote that holds what a stream offers to its checks. */
export function offeredBranch(stream: StreamId): string {
  return `${OFFERED_PREFIX}${stream}`;
}

async function sendToChecks(
  project: ProjectConfig,
  commit: CommitId,
  { branch, by }: { readonly branch: string; readonly by: string },
): Promise<void> {
  const remote = remoteOf(project);
  if (!remote) throw new Error(`The project ${project.id} has no remote to offer the work of ${by} to.`);
  const sent = await replace(project.repository, commit, { ...remote, branch });
  if (sent.ok) return;
  throw new Error(`The remote did not take what ${by} offers to its checks. Git said: ${sent.output}`);
}

/**
 * Takes a candidate of a stream to the remote, on the branch of the stream for checks. That branch
 * is boros's own there and holds one offer at a time: each new one takes the place of the one
 * before, whatever it was.
 */
export function offerTo(project: ProjectConfig, stream: StreamId, commit: CommitId): Promise<void> {
  return sendToChecks(project, commit, { branch: offeredBranch(stream), by: stream });
}

export async function offerTrunkAnew(
  project: ProjectConfig,
  trunk: CommitId,
  round: EffectId,
): Promise<CommitId> {
  const message = `The trunk at ${trunk}, asked by itself as ${round}`;
  const files = { tree: `${trunk}^{tree}`, onto: trunk, message };
  const commit = await makeCommitWithDatesOf(project.repository, trunk, files);
  await sendToChecks(project, commit, { branch: OFFERED_TRUNK_BRANCH, by: `the trunk at ${trunk}` });
  return commit;
}
