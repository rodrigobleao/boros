import type { CommitId, StreamId } from "@boros/kernel";
import type { ComparisonWithTrunk, EntryOfTrunk, ReaderOfTrunk } from "../merge/reader-of-trunk.ts";
import { changeBetween, type Files, type MemoryRepository } from "./memory-repository.ts";

type WorkInMemory = { readonly head: CommitId; readonly held: Files };

function listCommitsAfter(repository: MemoryRepository, start: CommitId, tip: CommitId): EntryOfTrunk[] {
  const line = repository.lineOf(tip);
  const began = line.indexOf(start);
  return line.slice(began + 1).map((commit, index) => {
    const before = repository.filesOf(line[began + index] ?? start);
    const { paths } = changeBetween(before, repository.filesOf(commit));
    return { commit, title: repository.titleOf(commit), paths };
  });
}

function listPathsOfWork(repository: MemoryRepository, { head, held }: WorkInMemory): string[] {
  const committed = listCommitsAfter(repository, repository.forkOf(head), head);
  const loose = changeBetween(repository.filesOf(head), held).paths;
  return [...new Set([...committed.flatMap(({ paths }) => paths), ...loose])].sort();
}

function compareWorkInMemory(
  repository: MemoryRepository,
  work: WorkInMemory | undefined,
  known: readonly CommitId[],
): ComparisonWithTrunk {
  const to = repository.trunk;
  const starts = work ? [...known, repository.forkOf(work.head)] : known;
  const from = repository.lineOf(to).findLast((commit) => starts.includes(commit));
  if (from === undefined) return { kind: "nothing-to-compare-from" };
  const pathsOfStream = work ? listPathsOfWork(repository, work) : [];
  return { kind: "compared", from, to, entries: listCommitsAfter(repository, from, to), pathsOfStream };
}

export function compareStreamsWithTrunkInMemory(
  repository: MemoryRepository,
  streams: ReadonlyMap<StreamId, { readonly head: CommitId; readonly shelf?: Files | undefined }>,
  filesInFolderOf: (stream: StreamId) => Files,
): ReaderOfTrunk["compareWithTrunk"] {
  return async (_, stream, known) => {
    const found = streams.get(stream);
    const work = found && { head: found.head, held: found.shelf ?? filesInFolderOf(stream) };
    return compareWorkInMemory(repository, work, known);
  };
}
