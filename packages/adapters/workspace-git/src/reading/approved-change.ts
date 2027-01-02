import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ChangeBesideLines,
  type CommitsToCompare,
  type ComparisonWithApproved,
  compareChangeWithApproved,
  type FileOfChange,
  type LineOfChange,
  type ProjectConfig,
} from "@boros/application";
import type { CommitId } from "@boros/kernel";
import { git, gitOutput, trunkOf } from "../shared/git.ts";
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

const COMPARED_FOLDER_PREFIX = "boros-compared-";
const STATUS_OF_MISSING_OBJECT = 1;

const LAST_ADDED_LINE_WITHOUT_END = /\n\+[^\n]*\n\\/;

function readLinesOfPatch(patchOfFile: string): LineOfChange[] {
  const [, ...hunks] = patchOfFile.split(START_OF_HUNK);
  const rows = hunks.flatMap((hunk) => hunk.split("\n"));
  return rows.flatMap((row): LineOfChange[] => {
    if (row.startsWith("+")) return [{ change: "added", text: row.slice(1) }];
    return row.startsWith("-") ? [{ change: "removed", text: row.slice(1) }] : [];
  });
}

function readChangeBesideLines(entry: EntryOfFile, patches: readonly string[]): ChangeBesideLines {
  const { status, mode, modeBefore, pathBefore } = entry;
  const usualMode = status === ADDED ? MODE_OF_PLAIN_FILE : modeBefore;
  return {
    newMode: mode === usualMode ? undefined : mode,
    pathBefore,
    lacksEndOfLastLine: patches.some((patch) => LAST_ADDED_LINE_WITHOUT_END.test(patch)),
  };
}

function readFileOfChange({ entry, patches }: FileInPatch): FileOfChange {
  const lines = patches.flatMap(readLinesOfPatch);
  const canBeShownAsLines = lines.every(({ text }) => isPlainText(text));
  return {
    path: decodeBytes(entry.path),
    lines: canBeShownAsLines ? lines.map((line) => ({ ...line, text: decodeBytes(line.text) })) : lines,
    canBeShownAsLines,
    besideLines: readChangeBesideLines(entry, patches),
  };
}

async function readChangeSinceTrunk(
  project: ProjectConfig,
  commit: CommitId,
  into: string,
): Promise<FileOfChange[]> {
  const { repository } = project;
  const fork = await gitOutput(repository, ["merge-base", commit, trunkOf(project)]);
  const files = await readFilesInPatch(repository, { from: fork, to: commit, into });
  return files.map(readFileOfChange);
}

export async function isMissingInRepository(repository: string, commit: CommitId): Promise<boolean> {
  const asked = ["cat-file", "-e", commit];
  const { ok, status, output } = await git(repository, asked);
  if (ok) return false;
  if (status === STATUS_OF_MISSING_OBJECT && output === "") return true;
  throw new Error(`git ${asked.join(" ")} failed in ${repository}: ${output}`);
}

export async function compareWithApprovedCommit(
  project: ProjectConfig,
  { approved, present, maxChars }: CommitsToCompare,
): Promise<ComparisonWithApproved | undefined> {
  if (await isMissingInRepository(project.repository, approved)) return undefined;
  const folder = await mkdtemp(join(tmpdir(), COMPARED_FOLDER_PREFIX));
  try {
    const before = await readChangeSinceTrunk(project, approved, join(folder, "approved.patch"));
    const now = await readChangeSinceTrunk(project, present, join(folder, "present.patch"));
    return compareChangeWithApproved(before, now, maxChars);
  } finally {
    await rm(folder, { recursive: true });
  }
}
