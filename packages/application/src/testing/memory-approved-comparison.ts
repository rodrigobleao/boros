import type { CommitId, FileChangedSince } from "@boros/kernel";
import {
  type CompareWithApprovedChange,
  compareChangeWithApproved,
  type FileOfChange,
} from "../review/approved-comparison.ts";
import type { ReaderOfChanges } from "../review/reader-of-changes.ts";
import { listChangedLinesOfTexts, listHunksOfTexts } from "./line-diff.ts";
import { modeOfFile } from "./memory-file-modes.ts";
import { type Files, type MemoryRepository, said } from "./memory-repository.ts";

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

function compareFileInMemory(before: Files, after: Files, path: string): FileChangedSince[] {
  const hasOtherModeOrKind = after.has(path) && modeOfFile(before, path) !== modeOfFile(after, path);
  if (before.get(path) === after.get(path) && !hasOtherModeOrKind) return [];
  const change = !before.has(path) ? "new" : after.has(path) ? "changed" : "gone";
  const [textBefore, textAfter] = [said(before, path), said(after, path)];
  const isBinary = `${textBefore}${textAfter}`.includes("\0");
  return [
    {
      file: { kind: "named", path },
      change,
      hasOtherModeOrKind,
      content: isBinary
        ? { kind: "binary" }
        : { kind: "text", hunks: listHunksOfTexts(textBefore, textAfter) },
    },
  ];
}

export function answerFilesChangedInMemory(
  repository: MemoryRepository,
): ReaderOfChanges["filesChangedSince"] {
  return async (_, { since, candidate }) => {
    const [before, after] = [repository.filesOf(since), repository.filesOf(candidate)];
    const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
    return paths.flatMap((path) => compareFileInMemory(before, after, path));
  };
}
