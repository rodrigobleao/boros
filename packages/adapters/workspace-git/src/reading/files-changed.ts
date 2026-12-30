import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CandidateAndCommitBefore } from "@boros/application";
import type { ContentChanged, FileChangedSince, HunkOfLines } from "@boros/kernel";
import {
  ADDED,
  decodeBytes,
  type EntryOfFile,
  type FileInPatch,
  isPlainText,
  MODE_OF_PLAIN_FILE,
  readFilesInPatch,
  START_OF_HUNK,
} from "./files-in-patch.ts";

const CHANGED_FOLDER_PREFIX = "boros-changed-";
const FILES_AS_THEY_ARE_IN_HUNKS = ["--no-renames", "--no-text", "--unified=0"];
const NOTICE_OF_BINARY_FILE = "\nBinary";
const DELETED = "D";

function readHunksOfPatch(patch: string): HunkOfLines[] {
  const [, ...hunks] = patch.split(START_OF_HUNK);
  return hunks.map((hunk) => {
    const rows = hunk.split("\n");
    const linesAfter = (sign: string) =>
      rows.filter((row) => row.startsWith(sign)).map((row) => row.slice(sign.length));
    return { removed: linesAfter("-"), added: linesAfter("+") };
  });
}

function readContentChanged(patches: readonly string[]): ContentChanged {
  const hunks = patches.flatMap(readHunksOfPatch);
  const isText =
    !patches.some((patch) => patch.includes(NOTICE_OF_BINARY_FILE)) &&
    hunks.every(({ removed, added }) => [...removed, ...added].every(isPlainText));
  if (!isText) return { kind: "binary" };
  const decoded = hunks.map(({ removed, added }) => ({
    removed: removed.map(decodeBytes),
    added: added.map(decodeBytes),
  }));
  return { kind: "text", hunks: decoded };
}

function readKindOfChange({ status, mode, modeBefore }: EntryOfFile) {
  if (status === ADDED) return { change: "new", hasOtherModeOrKind: mode !== MODE_OF_PLAIN_FILE } as const;
  if (status === DELETED) return { change: "gone", hasOtherModeOrKind: false } as const;
  return { change: "changed", hasOtherModeOrKind: mode !== modeBefore } as const;
}

function readFileChanged({ entry, patches }: FileInPatch): FileChangedSince {
  const file = isPlainText(entry.path)
    ? ({ kind: "named", path: decodeBytes(entry.path) } as const)
    : ({ kind: "unreadable" } as const);
  return { file, ...readKindOfChange(entry), content: readContentChanged(patches) };
}

export async function listFilesChangedSince(
  repository: string,
  { since, candidate }: CandidateAndCommitBefore,
): Promise<FileChangedSince[]> {
  const folder = await mkdtemp(join(tmpdir(), CHANGED_FOLDER_PREFIX));
  try {
    const written = { from: since, to: candidate, into: join(folder, "changed.patch") };
    const files = await readFilesInPatch(repository, { ...written, asked: FILES_AS_THEY_ARE_IN_HUNKS });
    return files.map(readFileChanged);
  } finally {
    await rm(folder, { recursive: true });
  }
}
