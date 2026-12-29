import type { CommitId, EffectId } from "@boros/kernel";
import type { MemoryRepository } from "./memory-repository.ts";

export class MemoryTrunkOffers {
  readonly commits: CommitId[] = [];
  private readonly madeInRounds = new Map<string, CommitId>();
  private readonly repository: MemoryRepository;

  constructor(repository: MemoryRepository) {
    this.repository = repository;
  }

  offerTrunk(trunk: CommitId, round: EffectId): CommitId {
    const key = `${trunk} in ${round}`;
    const made = this.madeInRounds.get(key) ?? this.repository.commit(this.repository.filesOf(trunk), trunk);
    this.madeInRounds.set(key, made);
    this.commits.push(made);
    return made;
  }
}
