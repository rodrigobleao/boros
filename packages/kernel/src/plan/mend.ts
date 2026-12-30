import type { FileOfAddedLine } from "../keys/added-lines.ts";
import { isInPatterns } from "./path-pattern.ts";
import type { Risk } from "./risk.ts";

export type HunkOfLines = Readonly<{ removed: readonly string[]; added: readonly string[] }>;

export type ContentChanged = Readonly<{ kind: "text"; hunks: readonly HunkOfLines[] }> | { kind: "binary" };

export type FileChangedSince = Readonly<{
  file: FileOfAddedLine;
  change: "new" | "changed" | "gone";
  hasOtherModeOrKind: boolean;
  content: ContentChanged;
}>;

export type JudgementOfMend =
  | Readonly<{ kind: "only_adds_to_tests"; paths: readonly string[] }>
  | Readonly<{ kind: "not_only_tests" }>
  | Readonly<{ kind: "loosens_test" }>;

const WORD_THAT_MAY_KEEP_TEST_FROM_RUNNING = /\b(?:skip|only|todo|fails|skipIf|runIf)\b/;
const EDGE_OF_BLOCK_COMMENT = /\/\*|\*\//;
const RETURN_OF_NOTHING = /\breturn\s*(?:;|\}|\/\/|$)/;
const IMPORT_STATEMENTS_FROM_START =
  /import (?<type>type )?(?<names>[\w$\s{},*]+) from (?<quote>["'])(?<module>[^"'\n]+)\k<quote>;?\n/gy;
const MARK_OF_TYPE = "type ";

type NameBroughtIn = Readonly<{ name: string; isType: boolean }>;

type ImportStatement = Readonly<{ module: string; names: readonly NameBroughtIn[] }>;

function listNamesBetweenCommas(text: string): string[] {
  const names = text.split(",").map((name) => name.trim().replace(/\s+/g, " "));
  return names.filter((name) => name !== "");
}

function readImportStatement(groups: Readonly<Record<string, string>>): ImportStatement {
  const { type, names = "", module = "" } = groups;
  const [outsideBraces = "", insideBraces = ""] = names.split(/[{}]/);
  const areAllTypes = type !== undefined;
  const whole = listNamesBetweenCommas(outsideBraces).map((name) => ({
    name: `whole ${name}`,
    isType: areAllTypes,
  }));
  const named = listNamesBetweenCommas(insideBraces).map((written) => {
    const isMarked = written.startsWith(MARK_OF_TYPE);
    const name = isMarked ? written.slice(MARK_OF_TYPE.length) : written;
    return { name, isType: areAllTypes || isMarked };
  });
  return { module, names: [...whole, ...named] };
}

function readImportsFromStart(lines: readonly string[]) {
  const text = lines.map((line) => `${line}\n`).join("");
  const found = [...text.matchAll(IMPORT_STATEMENTS_FROM_START)];
  return {
    imports: found.map(({ groups = {} }) => readImportStatement(groups)),
    hasNothingElse: found.map(([statement]) => statement).join("") === text,
  };
}

function bringsEveryNameOf(replaced: ImportStatement, by: ImportStatement): boolean {
  return (
    replaced.module === by.module &&
    replaced.names.length > 0 &&
    replaced.names.every(({ name, isType }) =>
      by.names.some((brought) => brought.name === name && (isType || !brought.isType)),
    )
  );
}

function takesOnlyImportsItReplaces({ removed, added }: HunkOfLines): boolean {
  const taken = readImportsFromStart(removed);
  const { imports } = readImportsFromStart(added);
  return (
    taken.hasNothingElse &&
    taken.imports.every((replaced) => imports.some((by) => bringsEveryNameOf(replaced, by)))
  );
}

function mayKeepTestFromRunning(line: string): boolean {
  return [WORD_THAT_MAY_KEEP_TEST_FROM_RUNNING, EDGE_OF_BLOCK_COMMENT, RETURN_OF_NOTHING].some((pattern) =>
    pattern.test(line),
  );
}

function isLoosened({ change, hasOtherModeOrKind, content }: FileChangedSince): boolean {
  if (change === "new") return false;
  if (change === "gone" || hasOtherModeOrKind || content.kind === "binary") return true;
  const { hunks } = content;
  return (
    hunks.length === 0 ||
    hunks.some((hunk) => !takesOnlyImportsItReplaces(hunk) || hunk.added.some(mayKeepTestFromRunning))
  );
}

function isNewAndNoPlainText({ change, hasOtherModeOrKind, content }: FileChangedSince): boolean {
  return change === "new" && (hasOtherModeOrKind || content.kind === "binary");
}

export function judgeMend(
  files: readonly FileChangedSince[],
  { judges }: Risk,
  pathsRunByName: readonly string[],
): JudgementOfMend {
  const isTest = (path: string) =>
    isInPatterns(judges.tests, path) && !isInPatterns(judges.paths, path) && !pathsRunByName.includes(path);
  const paths = files.flatMap(({ file }) => (file.kind === "named" && isTest(file.path) ? [file.path] : []));
  if (files.length === 0 || paths.length < files.length) return { kind: "not_only_tests" };
  if (files.some(isLoosened)) return { kind: "loosens_test" };
  if (files.some(isNewAndNoPlainText)) return { kind: "not_only_tests" };
  return { kind: "only_adds_to_tests", paths };
}
