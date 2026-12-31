import type { FileMove, ReaderOfTrunk } from "../merge/reader-of-trunk.ts";
import type { Files, MemoryRepository } from "./memory-repository.ts";

function lastNameOf(path: string): string | undefined {
  return path.split("/").at(-1);
}

function pairFilesThatMoved(before: Files, after: Files): FileMove[] {
  const gone = [...before.keys()].filter((path) => !after.has(path)).sort();
  const added = [...after.keys()].filter((path) => !before.has(path)).sort();
  return added.flatMap((to) => {
    const alike = gone.filter((path) => before.get(path) === after.get(to));
    const from = alike.find((path) => lastNameOf(path) === lastNameOf(to)) ?? alike[0];
    if (from === undefined) return [];
    gone.splice(gone.indexOf(from), 1);
    return [{ from, to }];
  });
}

export function answerFilesOfTrunkInMemory(repository: MemoryRepository): ReaderOfTrunk["listFilesOfTrunk"] {
  return async (_, commit = repository.trunk) => ({
    commit,
    paths: [...repository.filesOf(commit).keys()].sort(),
  });
}

export function answerMovesInMemory(repository: MemoryRepository): ReaderOfTrunk["listMovesOldestFirst"] {
  return async (_, upTo) => {
    const states = repository.lineOf(upTo).map((commit) => repository.filesOf(commit));
    return states.flatMap((after, index) => pairFilesThatMoved(states[index - 1] ?? after, after));
  };
}
