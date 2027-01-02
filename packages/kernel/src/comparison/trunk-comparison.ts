import { z } from "zod";
import { CommitIdSchema, type Plan, type Step, SummarySchema } from "../plan/plan.ts";
import { MAX_CHANGED_PATH_CHARS, MAX_CHANGED_PATHS } from "../plan/risk.ts";
import { matchesAny } from "../shared/glob.ts";

export const MAX_COMPARED_ENTRIES = 5_000;

export const MAX_KEPT_ENTRIES = 100;

export const MAX_NAMED_PATHS_OF_ENTRY = 20;

const PathSchema = z.string().min(1).max(MAX_CHANGED_PATH_CHARS);

const upToWhere = { from: CommitIdSchema, to: CommitIdSchema };

const whichEntry = { commit: CommitIdSchema, title: SummarySchema };

const ComparedEntrySchema = z.object({ ...whichEntry, paths: z.array(PathSchema).max(MAX_CHANGED_PATHS) });
type ComparedEntry = z.infer<typeof ComparedEntrySchema>;

export const WhatEnteredTrunkSchema = z.object({
  ...upToWhere,
  entries: z.array(ComparedEntrySchema).min(1).max(MAX_COMPARED_ENTRIES),
  pathsOfStream: z.array(PathSchema).max(MAX_CHANGED_PATHS),
});
type WhatEnteredTrunk = z.infer<typeof WhatEnteredTrunkSchema>;

const KeptEntrySchema = z.object({
  ...whichEntry,
  paths: z.array(PathSchema).max(MAX_NAMED_PATHS_OF_ENTRY),
  pathsLeftOut: z.number().int().positive().optional(),
});
type KeptEntry = z.infer<typeof KeptEntrySchema>;

export const TrunkComparisonSchema = z.object({
  ...upToWhere,
  entries: z.array(KeptEntrySchema).min(1).max(MAX_KEPT_ENTRIES),
  entriesLeftOut: z.number().int().positive().optional(),
});
export type TrunkComparison = z.infer<typeof TrunkComparisonSchema>;

type WhereInPlan = { readonly plan: Plan; readonly step: number; readonly allSealed: boolean };

const PATH_GOES_ON_BEFORE = /[\p{L}\p{N}_./-]$/u;
const PATH_GOES_ON_AFTER = /^(?:[\p{L}\p{N}_/-]|\.[\p{L}\p{N}_])/u;

function listStepsNotSealed({ plan, step, allSealed }: WhereInPlan): readonly Step[] {
  return allSealed ? [] : plan.slice(step);
}

function isWrittenWholeIn(text: string, written: string): boolean {
  const pieces = text.split(written);
  return pieces.slice(1).some((after, index) => {
    const before = pieces.slice(0, index + 1).join(written);
    return !PATH_GOES_ON_BEFORE.test(before) && !PATH_GOES_ON_AFTER.test(after);
  });
}

function listWaysToWritePath(path: string): string[] {
  const names = path.split("/");
  const fromLowerFolders = names.slice(1, -1).map((_, index) => names.slice(index + 1).join("/"));
  return [path, ...fromLowerFolders].flatMap((written) => [written, `./${written}`]);
}

function isPathNamedByStep({ paths = [], instructions }: Step, path: string): boolean {
  if (matchesAny(paths, path)) return true;
  return listWaysToWritePath(path).some((written) => isWrittenWholeIn(instructions, written));
}

export function listPathsThatMatter(
  paths: readonly string[],
  pathsOfStream: readonly string[],
  where: WhereInPlan,
): string[] {
  const changed = new Set(pathsOfStream);
  const steps = listStepsNotSealed(where);
  return paths.filter((path) => changed.has(path) || steps.some((step) => isPathNamedByStep(step, path)));
}

function isEntryTouchingWork({ paths }: KeptEntry): boolean {
  return paths.length > 0;
}

export function isWorkTouchedByTrunk({ entries }: TrunkComparison): boolean {
  return entries.some(isEntryTouchingWork);
}

function keepEntriesTouchingWorkFirst(
  entries: readonly KeptEntry[],
  leftOutBefore: number,
): Pick<TrunkComparison, "entries" | "entriesLeftOut"> {
  const others = entries.filter((entry) => !isEntryTouchingWork(entry));
  const kept = [...entries.filter(isEntryTouchingWork), ...others].slice(0, MAX_KEPT_ENTRIES);
  const entriesLeftOut = leftOutBefore + entries.length - kept.length;
  return { entries: kept, ...(entriesLeftOut === 0 ? {} : { entriesLeftOut }) };
}

function nameFirstPaths(matter: readonly string[]): Pick<KeptEntry, "paths" | "pathsLeftOut"> {
  const paths = matter.slice(0, MAX_NAMED_PATHS_OF_ENTRY);
  const pathsLeftOut = matter.length - paths.length;
  return { paths, ...(pathsLeftOut === 0 ? {} : { pathsLeftOut }) };
}

export function keepWhatMatters(
  { from, to, entries, pathsOfStream }: WhatEnteredTrunk,
  where: WhereInPlan,
): TrunkComparison {
  const said = entries.map(({ commit, title, paths }: ComparedEntry) => ({
    commit,
    title,
    ...nameFirstPaths(listPathsThatMatter(paths, pathsOfStream, where)),
  }));
  return { from, to, ...keepEntriesTouchingWorkFirst(said, 0) };
}

export function joinComparisons(earlier: TrunkComparison, later: TrunkComparison): TrunkComparison {
  const saidAgain = new Set(later.entries.map(({ commit }) => commit));
  const onlyEarlier = earlier.entries.filter(({ commit }) => !saidAgain.has(commit));
  const leftOutBefore = (earlier.entriesLeftOut ?? 0) + (later.entriesLeftOut ?? 0);
  return {
    from: earlier.from,
    to: later.to,
    ...keepEntriesTouchingWorkFirst([...onlyEarlier, ...later.entries], leftOutBefore),
  };
}
