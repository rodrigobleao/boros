import type { CommitId } from "@boros/kernel";
import { cutLinesAroundPlace, MAX_SUBJECTS_OF_JOINED_FILE } from "../merge/joined-place.ts";
import type { FileThatWasJoined, JoinedPlaceInFile, ReaderOfChanges } from "../review/reader-of-changes.ts";
import { joinWorkInMemory, type WorkToJoinInMemory } from "./memory-joined-clash.ts";
import { type PlaceInMemory, splitTextIntoLines } from "./memory-joined-file.ts";
import { type MemoryRepository, said } from "./memory-repository.ts";

function showPlaceInMemory(path: string, place: PlaceInMemory, file: readonly string[]): JoinedPlaceInFile {
  const from = place.line - 1;
  const until = from + splitTextIntoLines(place.result).length;
  return { path, ...place, ...cutLinesAroundPlace(file, { from, until }) };
}

function tellWhatTrunkDidToFile(
  repository: MemoryRepository,
  path: string,
  { work, trunk }: WorkToJoinInMemory,
): FileThatWasJoined {
  const ofWork = repository.lineOf(work);
  const textAt = (commit: CommitId) => said(repository.filesOf(commit), path);
  const changing = repository.lineOf(trunk).filter((commit, index, line) => {
    const parent = line[index - 1];
    return !ofWork.includes(commit) && parent !== undefined && textAt(commit) !== textAt(parent);
  });
  const subjects = changing.toReversed().map((commit) => repository.titleOf(commit));
  const newestSubjects = subjects
    .slice(0, MAX_SUBJECTS_OF_JOINED_FILE)
    .map((text) => ({ kind: "text", text }) as const);
  return { path, commitsOfTrunk: subjects.length, newestSubjects };
}

export function answerJoinedPlacesInMemory(
  repository: MemoryRepository,
): ReaderOfChanges["readJoinedPlaces"] {
  return async (_, { head, from, onto }) => {
    for (const commit of [head, from, onto]) repository.refuseUnknown(commit);
    const sides = { work: from, trunk: onto };
    const joined = joinWorkInMemory(repository, sides, []);
    if (!joined) {
      throw new Error(
        `The work at ${from} cannot be joined with the trunk at ${onto}, so the commit ${head} is not what joining them made.`,
      );
    }
    if (joined.head !== head || joined.places.size === 0) {
      throw new Error(
        `The commit ${head} is not one where places of the work at ${from} were joined with the trunk at ${onto}.`,
      );
    }
    const files = repository.filesOf(head);
    return {
      places: [...joined.places].flatMap(([path, places]) =>
        places.map((place) => showPlaceInMemory(path, place, splitTextIntoLines(said(files, path)))),
      ),
      files: [...joined.places.keys()].map((path) => tellWhatTrunkDidToFile(repository, path, sides)),
    };
  };
}
