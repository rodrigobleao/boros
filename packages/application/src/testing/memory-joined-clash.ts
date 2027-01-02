import { type CommitId, countAndNameClashingPaths } from "@boros/kernel";
import { canJoinedPlacesBeRead } from "../merge/joined-place.ts";
import type { WorkJoinedOnTrunk } from "../merge/way-onto-trunk.ts";
import { type FileJoinedInMemory, joinFileInMemory, type PlaceInMemory } from "./memory-joined-file.ts";
import type { BranchOfOwnCommits } from "./memory-own-commits.ts";
import { type Files, type MemoryRepository, putChangeOnTopOf } from "./memory-repository.ts";
import { moveBranchToReplayed } from "./memory-trunk-entry.ts";

type SidesOfFiles = { readonly ours: Files; readonly base: Files; readonly theirs: Files };

type PlacesByPath = ReadonlyMap<string, readonly PlaceInMemory[]>;

type FilesJoined = { readonly files: Files; readonly places: PlacesByPath };

type LimitsOfJoining = { readonly generated: readonly string[]; readonly maxCharsOfPlaces: number };

export type WorkToJoinInMemory = { readonly work: CommitId; readonly trunk: CommitId };

type WorkJoinedInMemory = {
  readonly head: CommitId;
  readonly commits: readonly { readonly was: CommitId; readonly made: CommitId }[];
  readonly places: PlacesByPath;
};

function joinVersionsOfFile(
  path: string,
  { ours, base, theirs }: SidesOfFiles,
): FileJoinedInMemory | undefined {
  const [before, trunk, stream] = [base.get(path), ours.get(path), theirs.get(path)];
  if (before === undefined || trunk === undefined || stream === undefined) return undefined;
  return joinFileInMemory({ base: before, trunk, stream });
}

function joinFilesInMemory(sides: SidesOfFiles, generated: readonly string[]): FilesJoined | undefined {
  const onTop = putChangeOnTopOf(sides.ours, sides.base, sides.theirs);
  const files = new Map(onTop.files);
  const places = new Map<string, readonly PlaceInMemory[]>();
  for (const path of onTop.clashing) {
    const joined = generated.includes(path) ? undefined : joinVersionsOfFile(path, sides);
    if (!joined) return undefined;
    files.set(path, joined.text);
    places.set(path, joined.places);
  }
  return { files, places };
}

export function joinWorkInMemory(
  repository: MemoryRepository,
  { work, trunk }: WorkToJoinInMemory,
  generated: readonly string[],
): WorkJoinedInMemory | undefined {
  const [line, ofTrunk] = [repository.lineOf(work), repository.lineOf(trunk)];
  const fork = line.reduce((under, each) => (ofTrunk.includes(each) ? each : under));
  const joinSides = (ours: CommitId, base: CommitId, theirs: CommitId) => {
    const [filesOfOurs, filesOfBase] = [repository.filesOf(ours), repository.filesOf(base)];
    const sides = { ours: filesOfOurs, base: filesOfBase, theirs: repository.filesOf(theirs) };
    return joinFilesInMemory(sides, generated);
  };
  const whole = joinSides(trunk, fork, work);
  if (!whole) return undefined;
  let before = fork;
  let onto = trunk;
  const commits: { was: CommitId; made: CommitId }[] = [];
  for (const was of line.slice(line.indexOf(fork) + 1)) {
    const joined = joinSides(onto, before, was);
    if (!joined) return undefined;
    onto = repository.makeJoinedCommit(was, joined.files, onto);
    commits.push({ was, made: onto });
    before = was;
  }
  return repository.isHolding(onto, whole.files) ? { head: onto, commits, places: whole.places } : undefined;
}

export function joinClashInMemory(
  repository: MemoryRepository,
  branch: BranchOfOwnCommits,
  { generated, maxCharsOfPlaces }: LimitsOfJoining,
): WorkJoinedOnTrunk | undefined {
  const { head: from } = branch;
  const { trunk: onto } = repository;
  const made = joinWorkInMemory(repository, { work: from, trunk: onto }, generated);
  const files = made && countAndNameClashingPaths([...made.places.keys()]);
  if (!files || !canJoinedPlacesBeRead([...made.places.values()].flat(), maxCharsOfPlaces)) return undefined;
  moveBranchToReplayed(branch, { commits: made.commits });
  const joining = { head: made.head, from, onto, files };
  branch.joinings.set(made.head, joining);
  return joining;
}

export function findJoiningInMemory(
  { head, joinings }: BranchOfOwnCommits,
  verified: CommitId,
): WorkJoinedOnTrunk | undefined {
  const joining = joinings.get(head);
  return joining?.from === verified ? joining : undefined;
}

export function undoJoiningInMemory(
  repository: MemoryRepository,
  branch: BranchOfOwnCommits,
  verified: CommitId,
): void {
  if (repository.isAncestor(branch.head, repository.trunk)) return;
  const joining = findJoiningInMemory(branch, verified);
  if (joining) branch.head = joining.from;
}
