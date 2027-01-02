import type { ReaderOfChanges } from "../review/reader-of-changes.ts";
import { answerComparisonsInMemory, answerFilesChangedInMemory } from "./memory-approved-comparison.ts";
import { answerJoinedPlacesInMemory } from "./memory-joined-places.ts";
import type { MemoryRepository } from "./memory-repository.ts";

export function answerFromCommitsInMemory(
  repository: MemoryRepository,
): Omit<ReaderOfChanges, "pathsChangedBySeal"> {
  return {
    compareWithApprovedChange: answerComparisonsInMemory(repository),
    filesChangedSince: answerFilesChangedInMemory(repository),
    readJoinedPlaces: answerJoinedPlacesInMemory(repository),
  };
}
