import { isUtf8 } from "node:buffer";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
import { z } from "zod";
import { git, gitOutput, trunkOf } from "../shared/git.ts";
import { PATCH_OF_EVERY_CHANGE } from "./patch.ts";

const COMPARED_FOLDER_PREFIX = "boros-compared-";
const STATUS_OF_MISSING_OBJECT = 1;

const FILE_CHANGED =
  /:(?<modeBefore>\d+) (?<mode>\d+) \w+ \w+ (?:R\d+\0(?<pathBefore>[^\0]*)|(?<status>[A-Z]))\0(?<path>[^\0]*)\0/gy;
const START_OF_FILE = "\ndiff ";
const SECTIONS_OF_CHANGED_TYPE = 2;
const START_OF_HUNK = "\n@@ -";
const LAST_ADDED_LINE_WITHOUT_END = /\n\+[^\n]*\n\\/;

const ADDED = "A";
const TYPE_CHANGED = "T";
const MODE_OF_PLAIN_FILE = "100644";

const EntryOfFileSchema = z.object({
  modeBefore: z.string(),
  mode: z.string(),
  status: z.string().optional(),
  pathBefore: z.string().optional(),
  path: z.string(),
});

type EntryOfFile = z.infer<typeof EntryOfFileSchema>;

function decodeBytes(bytes: string): string {
  return Buffer.from(bytes, "latin1").toString("utf8");
}

function isPlainText(bytes: string): boolean {
  return !bytes.includes("\0") && isUtf8(Buffer.from(bytes, "latin1"));
}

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

function readFileOfChange(entry: EntryOfFile, patches: readonly string[]): FileOfChange {
  const lines = patches.flatMap(readLinesOfPatch);
  const canBeShownAsLines = lines.every(({ text }) => isPlainText(text));
  return {
    path: decodeBytes(entry.path),
    lines: canBeShownAsLines ? lines.map((line) => ({ ...line, text: decodeBytes(line.text) })) : lines,
    canBeShownAsLines,
    besideLines: readChangeBesideLines(entry, patches),
  };
}

function readFilesOfChange(printed: string): FileOfChange[] {
  const entries = [...printed.matchAll(FILE_CHANGED)];
  const lengthOfEntries = entries.map(([entry]) => entry).join("").length;
  const patchWithoutSeparator = printed.slice(lengthOfEntries + 1);
  const [, ...patches] = `\n${patchWithoutSeparator}`.split(START_OF_FILE);
  return entries.map(({ groups }) => {
    const entry = EntryOfFileSchema.parse(groups);
    const count = entry.status === TYPE_CHANGED ? SECTIONS_OF_CHANGED_TYPE : 1;
    return readFileOfChange(entry, patches.splice(0, count));
  });
}

async function readChangeSinceTrunk(
  project: ProjectConfig,
  commit: CommitId,
  into: string,
): Promise<FileOfChange[]> {
  const { repository } = project;
  const fork = await gitOutput(repository, ["merge-base", commit, trunkOf(project)]);
  const printed = ["--raw", "-z", "--patch", `--output=${into}`];
  await gitOutput(repository, ["diff", ...PATCH_OF_EVERY_CHANGE, ...printed, fork, commit]);
  return readFilesOfChange(await readFile(into, "latin1"));
}

async function isMissingInRepository(repository: string, commit: CommitId): Promise<boolean> {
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
