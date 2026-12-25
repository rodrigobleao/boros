import type { ProjectConfig } from "@boros/application";
import type { CommitId, StreamId } from "@boros/kernel";
import { isAncestor } from "./checkout.ts";
import { gitOutput, trunkOf } from "./git.ts";
import { patchBetweenCommits } from "./patch.ts";
import { ownMark } from "./seal-message.ts";

function newestCommitNotOfStream(repository: string, stream: StreamId, from: CommitId): Promise<string> {
  const notOfStream = ["--invert-grep", `--grep=^${ownMark(stream)}`];
  return gitOutput(repository, ["rev-list", "--max-count=1", ...notOfStream, from]);
}

export async function patchOfStreamOnTrunk(
  project: ProjectConfig,
  stream: StreamId,
  merged: CommitId,
): Promise<string> {
  const { repository } = project;
  if (!(await isAncestor(repository, merged, trunkOf(project)))) {
    throw new Error(
      `The commit ${merged} of the stream ${stream} is not on the trunk of the project ${project.id}.`,
    );
  }
  const trunkBefore = await newestCommitNotOfStream(repository, stream, merged);
  return patchBetweenCommits(repository, trunkBefore, merged);
}
