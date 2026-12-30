import type { CommitId, EffectId, StreamId } from "@boros/kernel";
import type { Files, MemoryRepository } from "./memory-repository.ts";

export type MemoryCandidate = { readonly round: EffectId; readonly commit: CommitId };

type CandidateToTake = {
  readonly stream: StreamId;
  readonly round: EffectId;
  readonly files: () => Files;
};

type HeadWithCandidate = { readonly head: CommitId; readonly kept?: MemoryCandidate | undefined };

export class MemoryCandidates {
  private readonly made = new Map<string, CommitId>();
  private readonly repository: MemoryRepository;

  constructor(repository: MemoryRepository) {
    this.repository = repository;
  }

  takeCandidate(
    { stream, round, files }: CandidateToTake,
    { head, kept }: HeadWithCandidate,
  ): MemoryCandidate {
    if (kept?.round === round) return kept;
    const held = files();
    const key = JSON.stringify([stream, round, head, [...held].sort(), [...(held.modes ?? [])].sort()]);
    const commit = this.made.get(key) ?? this.repository.commit(held, head);
    this.made.set(key, commit);
    return { round, commit };
  }
}
