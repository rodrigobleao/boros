import type { CommitId } from "@boros/kernel";
import type { ProjectConfig } from "../project/project.ts";

export type LineOfChange = Readonly<{ change: "added" | "removed"; text: string }>;

export type ChangeBesideLines = Readonly<{
  newMode?: string | undefined;
  pathBefore?: string | undefined;
  lacksEndOfLastLine: boolean;
}>;

export type FileOfChange = Readonly<{
  path: string;
  lines: readonly LineOfChange[];
  canBeShownAsLines: boolean;
  besideLines: ChangeBesideLines;
}>;

export type SideOfComparison = "approved" | "present";

export type LineThatDiffers = LineOfChange & Readonly<{ side: SideOfComparison }>;

export type FileThatDiffers = Readonly<{
  path: string;
  lines: readonly LineThatDiffers[];
  hasLinesLeftOut: boolean;
  differsBesideLines: boolean;
}>;

export type ComparisonWithApproved =
  | Readonly<{ kind: "same" }>
  | Readonly<{ kind: "different"; files: readonly FileThatDiffers[]; isCut: boolean }>;

export type CommitsToCompare = Readonly<{ approved: CommitId; present: CommitId; maxChars: number }>;

export type CompareWithApprovedChange = (
  project: ProjectConfig,
  commits: CommitsToCompare,
) => Promise<ComparisonWithApproved | undefined>;

type FilesOfChange = readonly FileOfChange[];
type ChangeOfFile = Omit<FileOfChange, "path">;
type UncutFileThatDiffers = Omit<FileThatDiffers, "hasLinesLeftOut">;

function listLinesMissingIn(other: readonly LineOfChange[], lines: readonly LineOfChange[]): LineOfChange[] {
  const unmatched = new Map<string, number>();
  const keyOf = ({ change, text }: LineOfChange) => JSON.stringify([change, text]);
  for (const line of other) unmatched.set(keyOf(line), (unmatched.get(keyOf(line)) ?? 0) + 1);
  return lines.filter((line) => {
    const count = unmatched.get(keyOf(line)) ?? 0;
    unmatched.set(keyOf(line), count - 1);
    return count <= 0;
  });
}

function hasSameOrderOfLines(one: ChangeOfFile, other: ChangeOfFile): boolean {
  const textsOf = ({ lines }: ChangeOfFile, wanted: LineOfChange["change"]) =>
    JSON.stringify(lines.flatMap(({ change, text }) => (change === wanted ? [text] : [])));
  return (
    textsOf(one, "added") === textsOf(other, "added") && textsOf(one, "removed") === textsOf(other, "removed")
  );
}

function hasSameChangeBesideLines(one: ChangeBesideLines, other: ChangeBesideLines): boolean {
  return (
    one.newMode === other.newMode &&
    one.pathBefore === other.pathBefore &&
    one.lacksEndOfLastLine === other.lacksEndOfLastLine
  );
}

const NO_CHANGE: ChangeOfFile = {
  lines: [],
  canBeShownAsLines: true,
  besideLines: { lacksEndOfLastLine: false },
};

function compareFile(
  path: string,
  ofApproved: FileOfChange | undefined,
  ofPresent: FileOfChange | undefined,
): UncutFileThatDiffers[] {
  const approved = ofApproved ?? NO_CHANGE;
  const present = ofPresent ?? NO_CHANGE;
  const lines = [
    ...listLinesMissingIn(present.lines, approved.lines).map(
      (line): LineThatDiffers => ({ side: "approved", ...line }),
    ),
    ...listLinesMissingIn(approved.lines, present.lines).map(
      (line): LineThatDiffers => ({ side: "present", ...line }),
    ),
  ];
  const isOnOneSide = ofApproved === undefined || ofPresent === undefined;
  const differsWithSameLines = lines.length === 0 && (isOnOneSide || !hasSameOrderOfLines(approved, present));
  const canBeShown = approved.canBeShownAsLines && present.canBeShownAsLines;
  const differsBesideLines =
    differsWithSameLines ||
    (lines.length > 0 && !canBeShown) ||
    !hasSameChangeBesideLines(approved.besideLines, present.besideLines);
  if (lines.length === 0 && !differsBesideLines) return [];
  return [{ path, lines: canBeShown ? lines : [], differsBesideLines }];
}

function cutFilesToLength(files: readonly UncutFileThatDiffers[], maxChars: number): ComparisonWithApproved {
  let charsLeft = maxChars;
  const isTakenWhole = (...texts: string[]): boolean => {
    const { length } = texts.join("");
    if (length > charsLeft) return false;
    charsLeft -= length;
    return true;
  };
  const named = files.filter(({ path }) => isTakenWhole(path));
  const shown = named.map((file): FileThatDiffers => {
    const lines = file.lines.filter(({ side, change, text }) => isTakenWhole(side, change, text));
    return { ...file, lines, hasLinesLeftOut: lines.length < file.lines.length };
  });
  const isCut = named.length < files.length || shown.some(({ hasLinesLeftOut }) => hasLinesLeftOut);
  return { kind: "different", files: shown, isCut };
}

export function compareChangeWithApproved(
  approved: FilesOfChange,
  present: FilesOfChange,
  maxChars: number,
): ComparisonWithApproved {
  const approvedByPath = new Map(approved.map((file) => [file.path, file]));
  const presentByPath = new Map(present.map((file) => [file.path, file]));
  const paths = [...new Set([...approvedByPath.keys(), ...presentByPath.keys()])].sort();
  const files = paths.flatMap((path) => compareFile(path, approvedByPath.get(path), presentByPath.get(path)));
  return files.length === 0 ? { kind: "same" } : cutFilesToLength(files, maxChars);
}
