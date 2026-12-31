import { lstat, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { MarkLeft } from "@boros/application";
import { z } from "zod";
import { readIfThere } from "../shared/absence.ts";
import { type Bound, outputInside } from "../shared/git.ts";

/**
 * The file, in the data of a checkout, that names the files the last replanting left with marks.
 * It is outside the working tree: no reset and no clean removes it, and no commit takes it. A
 * boros that starts again reads it there, so nothing about a replanting is kept in memory.
 */
const MARKED_RECORD = "boros-marked.json";

/**
 * At most this many lines are answered. With their names and the cut text, they fit in the detail
 * of a gate, two thousand characters, for paths of up to forty characters.
 */
export const MAX_MARKS_LEFT = 15;

/** Each line is cut to this many characters: the mark and the name of a commit after it fit. */
export const MAX_MARK_TEXT_CHARS = 60;

/**
 * The start of a line that git writes before or after the two versions of a clash. The line of `=`
 * between them is left alone: plain text uses it under titles.
 */
const MARK_LINE = /^(<{7}|>{7}) /;

/** What ends each entry when git is asked for a list that a program reads. */
const ENTRY_END = "\0";

/** What separates the name of a file from what git says about it before. */
const PATH_START = "\t";

const LINE_NAMING_MARKED = "Boros-Marked: ";

/** What the record holds: the paths of those files. */
export const MarkedSchema = z.array(z.string());

/** Where the record of a checkout is. Git says it, inside the data of that checkout. */
async function recordOf(checkout: Bound): Promise<string> {
  const path = await outputInside(checkout, ["rev-parse", "--git-path", MARKED_RECORD]);
  return resolve(checkout.workTree, path);
}

/** The files that git could not put together, each once: git lists one entry per version. */
export async function unmergedPaths(checkout: Bound): Promise<string[]> {
  return [...new Set(pathsOfIndexEntries(await outputInside(checkout, ["ls-files", "--unmerged", "-z"])))];
}

export function pathsOfIndexEntries(listed: string): string[] {
  const entries = listed.split(ENTRY_END).filter((entry) => entry !== "");
  return entries.map((entry) => entry.slice(entry.indexOf(PATH_START) + 1));
}

/** Writes which files a replanting left marked. Written again, it says the same. */
export async function recordMarked(checkout: Bound, paths: readonly string[]): Promise<void> {
  await writeFile(await recordOf(checkout), JSON.stringify(paths));
}

export function writeLineNamingMarked(paths: readonly string[]): string {
  return `${LINE_NAMING_MARKED}${JSON.stringify(paths)}`;
}

export async function recordMarkedNamedIn(checkout: Bound, message: readonly string[]): Promise<void> {
  const line = message.find((each) => each.startsWith(LINE_NAMING_MARKED));
  if (line === undefined) return;
  await recordMarked(checkout, MarkedSchema.parse(JSON.parse(line.slice(LINE_NAMING_MARKED.length))));
}

/** Forgets the files that a replanting left marked: the step that it was for is over. */
export async function forgetMarked(checkout: Bound): Promise<void> {
  await rm(await recordOf(checkout), { force: true });
}

async function textOf(path: string): Promise<string | undefined> {
  return readIfThere(readFile(path, "utf8"));
}

/**
 * Whether there is a record of what a replanting left marked. A replanting forgets it when it
 * begins and writes it when it ends, also when it left nothing marked.
 */
export async function hasMarkedRecord(checkout: Bound): Promise<boolean> {
  return (await textOf(await recordOf(checkout))) !== undefined;
}

/**
 * The files that the record names, or nothing when there is no record: a workspace that is shelved
 * keeps the one apart from the other, since a record that names no file still says a replanting ended.
 */
export async function markedRecord(checkout: Bound): Promise<string[] | undefined> {
  const record = await textOf(await recordOf(checkout));
  return record === undefined ? undefined : MarkedSchema.parse(JSON.parse(record));
}

/** The files that the record names, or none when there is no record. */
async function markedIn(checkout: Bound): Promise<string[]> {
  return (await markedRecord(checkout)) ?? [];
}

/** The text of a file of the working tree, or nothing when it is no longer a file there. */
async function fileText(checkout: Bound, path: string): Promise<string | undefined> {
  const file = join(checkout.workTree, path);
  const stats = await readIfThere(lstat(file));
  return stats?.isFile() ? textOf(file) : undefined;
}

async function listMarkLines(checkout: Bound, path: string): Promise<[number, string][]> {
  const text = await fileText(checkout, path);
  const lines = [...(text ?? "").split("\n").entries()];
  return lines.filter(([, line]) => MARK_LINE.test(line));
}

export async function listMarkedPathsStillHoldingMarks(checkout: Bound): Promise<string[]> {
  const holding: string[] = [];
  for (const path of await markedIn(checkout)) {
    if ((await listMarkLines(checkout, path)).length > 0) holding.push(path);
  }
  return holding;
}

/**
 * The lines that still start with a mark, in the files the last replanting left marked. Only those
 * files are read: a file that holds such lines on purpose is never looked at unless it clashed.
 */
export async function marksLeftIn(checkout: Bound): Promise<MarkLeft[]> {
  const perFile: MarkLeft[][] = [];
  for (const path of await markedIn(checkout)) {
    const marked = await listMarkLines(checkout, path);
    perFile.push(
      marked.map(([index, line]) => ({
        path,
        line: index + 1,
        text: line.trimEnd().slice(0, MAX_MARK_TEXT_CHARS),
      })),
    );
  }
  return fairlyCut(perFile, MAX_MARKS_LEFT);
}

/**
 * At most `most` marks, taken a round at a time: the first mark of each file, then the second of
 * each, and so on. Every file is named before any file gets a second line, so a file that clashed
 * many times does not hide the others. They come back in the order of the files and their lines.
 */
function fairlyCut(perFile: readonly MarkLeft[][], most: number): MarkLeft[] {
  const ranked = perFile.flatMap((marks) => marks.map((mark, round) => ({ mark, round })));
  const byRound = ranked.toSorted((one, other) => one.round - other.round);
  const kept = new Set(byRound.slice(0, most).map(({ mark }) => mark));
  return ranked.map(({ mark }) => mark).filter((mark) => kept.has(mark));
}
