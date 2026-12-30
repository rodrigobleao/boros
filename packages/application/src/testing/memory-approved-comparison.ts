import type { CommitId } from "@boros/kernel";
import {
  type CompareWithApprovedChange,
  compareChangeWithApproved,
  type FileOfChange,
} from "../review/approved-comparison.ts";
import { listChangedLinesOfTexts } from "./line-diff.ts";
import { type MemoryRepository, said } from "./memory-repository.ts";

const MODE_OF_DELETED_FILE = "000000";

function listFilesOfChange(repository: MemoryRepository, commit: CommitId): FileOfChange[] {
  const before = repository.filesOf(repository.forkOf(commit));
  const after = repository.filesOf(commit);
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
    (path) => before.get(path) !== after.get(path),
  );
  return changed.map((path) => ({
    path,
    lines: listChangedLinesOfTexts(said(before, path), said(after, path)),
    canBeShownAsLines: !`${said(before, path)}${said(after, path)}`.includes("\0"),
    besideLines: { newMode: after.has(path) ? undefined : MODE_OF_DELETED_FILE, lacksEndOfLastLine: false },
  }));
}

export function answerComparisonsInMemory(repository: MemoryRepository): CompareWithApprovedChange {
  return async (_, { approved, present, maxChars }) => {
    if (!repository.isKnown(approved)) return undefined;
    const [before, now] = [listFilesOfChange(repository, approved), listFilesOfChange(repository, present)];
    return compareChangeWithApproved(before, now, maxChars);
  };
}
