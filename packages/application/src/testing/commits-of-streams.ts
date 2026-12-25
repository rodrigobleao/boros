import type { CommitId, ProjectId, StreamId } from "@boros/kernel";
import { patchBetweenFiles } from "./files-patch.ts";
import type { MemoryRepository } from "./memory-repository.ts";

export class CommitsOfStreams {
  private readonly commits = new Map<StreamId, ReadonlySet<CommitId>>();
  private readonly repository: MemoryRepository;

  constructor(repository: MemoryRepository) {
    this.repository = repository;
  }

  remember(stream: StreamId, commit: CommitId): void {
    this.commits.set(stream, new Set([...(this.commits.get(stream) ?? []), commit]));
  }

  patchBroughtIntoTrunk(project: ProjectId, stream: StreamId, merged: CommitId): string {
    const { repository } = this;
    if (!repository.isAncestor(merged, repository.trunk))
      throw new Error(
        `The commit ${merged} of the stream ${stream} is not on the trunk of the project ${project}.`,
      );
    const ofStream = this.commits.get(stream) ?? new Set();
    const trunkBefore = repository.newestCommitNotAmong(ofStream, merged);
    return patchBetweenFiles(repository.filesOf(trunkBefore), repository.filesOf(merged));
  }
}
