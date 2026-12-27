import type { CommitId } from "@boros/kernel";
import type { NamedLine } from "../refused-lines.ts";
import { countLinesOfText, lineBeforeChange } from "./line-diff.ts";
import { type MemoryRepository, said } from "./memory-repository.ts";

type BranchOfStream = Readonly<{ head: CommitId; steps: ReadonlyMap<CommitId, number | undefined> }>;

type CommitOfBranch = Readonly<{ commit: CommitId; parent: CommitId; step: number | undefined }>;

function listCommitsNewestFirst(repository: MemoryRepository, branch: BranchOfStream): CommitOfBranch[] {
  const line = repository.lineOf(branch.head);
  const fork = line.indexOf(repository.forkOf(branch.head));
  const made: CommitOfBranch[] = [];
  let lowest = Number.POSITIVE_INFINITY;
  for (let at = line.length - 1; at > fork; at--) {
    const [commit, parent] = [line[at], line[at - 1]];
    if (commit === undefined || parent === undefined) continue;
    const named = branch.steps.get(commit);
    const step = named !== undefined && named < lowest ? named : undefined;
    lowest = step ?? lowest;
    made.push({ commit, parent, step });
  }
  return made;
}

export function findStepsBehindLinesInMemory(
  repository: MemoryRepository,
  branch: BranchOfStream,
  judged: CommitId,
  lines: readonly NamedLine[],
): number[] {
  const commits = listCommitsNewestFirst(repository, branch);
  const textAt = (commit: CommitId, path: string) => said(repository.filesOf(commit), path);
  const stepOfLine = ({ path, line }: NamedLine): number | undefined => {
    let place = line;
    for (const { commit, parent, step } of commits) {
      const before = lineBeforeChange(textAt(parent, path), textAt(commit, path), place);
      if (before === undefined) return step;
      place = before;
    }
    return undefined;
  };
  const found = lines.flatMap((named) => {
    const { path, line } = named;
    const atHead = textAt(branch.head, path);
    if (atHead === textAt(repository.forkOf(branch.head), path)) return [];
    const isTraceable = atHead === textAt(judged, path) && line <= countLinesOfText(atHead);
    const step = isTraceable ? stepOfLine(named) : undefined;
    const changers = commits.filter(({ commit, parent }) => textAt(commit, path) !== textAt(parent, path));
    return step === undefined ? changers.map((each) => each.step) : [step];
  });
  const steps = found.filter((step) => step !== undefined);
  return [...new Set(steps)].sort((one, other) => one - other);
}
