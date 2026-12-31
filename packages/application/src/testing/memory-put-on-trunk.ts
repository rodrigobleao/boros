import type { CommitId } from "@boros/kernel";
import type { MemoryCandidate } from "./memory-candidates.ts";
import { listMarksInClashingFiles } from "./memory-marks.ts";
import { changeBetween, type Files, type MemoryRepository, putChangeOnTopOf } from "./memory-repository.ts";
import { keepSealOfReplayedCommit, type SealsOfCommits } from "./paths-of-seal.ts";

type BranchWithLooseWork = SealsOfCommits & {
  head: CommitId;
  kept?: MemoryCandidate | undefined;
  marked: readonly string[];
  replanted?: CommitId;
};

type WorkToPut = {
  readonly branch: BranchWithLooseWork;
  readonly held: Files;
  readonly generated: readonly string[];
};

type PlaceOfChange = { readonly base: Files; readonly ours: Files };

function takeVersionsOfTrunk(files: Files, trunk: Files, paths: readonly string[]): Files {
  const settled = new Map(files);
  for (const path of paths) {
    const onTrunk = trunk.get(path);
    if (onTrunk === undefined) settled.delete(path);
    else settled.set(path, onTrunk);
  }
  return settled;
}

export function listMarkedInCommits(
  repository: MemoryRepository,
  { head, marked }: Pick<BranchWithLooseWork, "head" | "marked">,
): string[] {
  if (repository.isAncestor(head, repository.trunk)) return [];
  const committed = repository.filesOf(head);
  return marked.filter((path) => listMarksInClashingFiles(committed, [path]).length > 0);
}

export function replantInMemory(repository: MemoryRepository, branch: BranchWithLooseWork): Files {
  if (!repository.isAncestor(branch.head, repository.trunk)) branch.replanted = branch.head;
  const { files, clashing } = repository.onTop(branch.replanted ?? repository.trunk);
  branch.head = repository.trunk;
  branch.marked = clashing;
  return files;
}

export function putWorkOnTrunkInMemory(
  repository: MemoryRepository,
  { branch, held, generated }: WorkToPut,
): Files {
  const { trunk } = repository;
  if (repository.isAncestor(trunk, branch.head)) return held;
  const marked = new Set(branch.marked);
  let before = repository.filesOf(repository.forkOf(branch.head));
  let ours = repository.filesOf(trunk);
  let beforeClash: PlaceOfChange | undefined;
  const putOnTop = (theirs: Files): Files => {
    const place = beforeClash ?? { base: before, ours };
    const { files, clashing } = putChangeOnTopOf(place.ours, place.base, theirs);
    beforeClash = clashing.length > 0 ? place : undefined;
    const made = clashing.filter((path) => generated.includes(path));
    for (const path of clashing) if (!made.includes(path)) marked.add(path);
    before = theirs;
    return takeVersionsOfTrunk(files, place.ours, made);
  };
  const line = repository.lineOf(branch.head);
  let head = trunk;
  for (const was of line.slice(line.indexOf(repository.forkOf(branch.head)) + 1)) {
    const files = putOnTop(repository.filesOf(was));
    if (changeBetween(ours, files).paths.length === 0) continue;
    ours = files;
    head = repository.commit(files, head, repository.titleOf(was));
    keepSealOfReplayedCommit(branch, was, head);
  }
  const loose = putOnTop(held);
  branch.head = head;
  branch.kept = undefined;
  branch.marked = [...marked].sort();
  return loose;
}
