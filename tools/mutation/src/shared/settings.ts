import { existsSync, readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { z } from "zod";
import { PACKAGE_FILE } from "../constants.ts";

/** The file at the root of a project that tells this tool what it does not find out by itself. */
export const SETTINGS_FILE = "mutation.json";

/** The file in which a workspace of pnpm names its packages. */
const PNPM_FILE = "pnpm-workspace.yaml";

/** Where a package keeps its code, when the project does not say. */
const CODE_OF_A_PACKAGE = "src/**";

/** How a test file is named, when the project does not say. */
const TESTS = ["**/*.test.ts"];

/** What only the tests use, when the project does not say: it is not tried, since no test is written for it. */
const NOT_TRIED = ["**/testing/**", "**/fixtures/**"];

/**
 * What is true of a project and not of every project. Each entry is a list of patterns of paths
 * from the root, as a shell writes them: `*` for a name, `**` for any folders.
 */
export type Settings = {
  /** Where the code is that is tried. */
  readonly sources: readonly string[];
  /** Which files are tests. */
  readonly tests: readonly string[];
  /** Which files under the sources are not tried. */
  readonly notTried: readonly string[];
  /** What a copy of the project leaves behind: what no test reads, and is large. */
  readonly notCopied: readonly string[];
  readonly notInARun: readonly string[];
};

const Patterns = z.array(z.string());

/** What a project may tell. Every key may be left out, and a key that is not one of these is refused. */
export const ToldSchema = z.strictObject({
  sources: Patterns.optional(),
  tests: Patterns.optional(),
  notTried: Patterns.optional(),
  notCopied: Patterns.optional(),
  notInARun: Patterns.optional(),
});

/** The part of a package file that this tool reads: the packages of a workspace of npm. */
const PackageSchema = z.object({ workspaces: Patterns.optional() });

const HOW_TO_TELL = `Its keys are "sources", "tests", "notTried", "notCopied" and "notInARun", each a list of patterns of paths from the root. Correct what is named above, or take it out.`;

/** Whether one of the patterns names the file. */
export function named(file: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => matchesGlob(file, pattern));
}

function textOf(root: string, file: string): string {
  return readFileSync(join(root, file), "utf8");
}

/** What a file of the project holds, read as JSON. It is nothing known until a schema reads it. */
function jsonOf(root: string, file: string): unknown {
  const text = textOf(root, file);
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not JSON. ${String(error)}`);
  }
}

/** What the project tells in its file of settings. Nothing, when it has none. */
function toldIn(root: string): z.infer<typeof ToldSchema> {
  if (!existsSync(join(root, SETTINGS_FILE))) return {};
  const told = ToldSchema.safeParse(jsonOf(root, SETTINGS_FILE));
  if (told.success) return told.data;
  throw new Error(
    `${SETTINGS_FILE} is not what this tool reads.\n${z.prettifyError(told.error)}\n${HOW_TO_TELL}`,
  );
}

/** The line that opens the list of the packages of a workspace of pnpm. */
const LIST_OPENS = /^packages:\s*$/;

/** A line of that list: a dash and a pattern, bare or between quotes. */
const LISTED = /^\s*-\s+["']?([^"'\s#]+)/;

/** A line that says nothing: an empty one, or a comment. It does not end a list. */
const SAYS_NOTHING = /^\s*(?:#.*)?$/;

/**
 * The patterns by which a workspace of pnpm names its packages, read from the text of its file. Only
 * the usual form is read, one pattern on a line: a file written another way names no package here,
 * and the project then says where its code is.
 */
export function pnpmPackages(text: string): string[] {
  const found: string[] = [];
  let inList = false;
  for (const line of text.split("\n")) {
    if (SAYS_NOTHING.test(line)) continue;
    const pattern = LISTED.exec(line)?.[1];
    if (inList && pattern !== undefined) found.push(pattern);
    else inList = LIST_OPENS.test(line);
  }
  return found;
}

/** What starts a pattern that takes folders out of a workspace. It names no package. */
const TAKEN_OUT = "!";

/**
 * Where the code of the project is, found from what it says of itself: under `src` of each package
 * of a workspace, of pnpm or of npm, and under `src` of the root for a project that is one package.
 */
function sourcesOf(root: string): string[] {
  const ofPnpm = existsSync(join(root, PNPM_FILE)) ? pnpmPackages(textOf(root, PNPM_FILE)) : [];
  const ofNpm = PackageSchema.parse(jsonOf(root, PACKAGE_FILE)).workspaces ?? [];
  const packages = [...ofPnpm, ...ofNpm].filter((pattern) => !pattern.startsWith(TAKEN_OUT));
  if (packages.length === 0) return [CODE_OF_A_PACKAGE];
  return packages.map((pattern) => `${pattern}/${CODE_OF_A_PACKAGE}`);
}

/**
 * What is true of the project in a folder: what its file of settings tells, and for what it does
 * not tell, what is found in the project or is usual. It fails, saying what to do, for a folder
 * that is no project and for settings that it cannot read.
 */
export function settingsOf(root: string): Settings {
  if (!existsSync(join(root, PACKAGE_FILE))) {
    throw new Error(
      `${root} has no ${PACKAGE_FILE}, so it is not the folder of a project. Start the tool in that folder, or name it with --root.`,
    );
  }
  const told = toldIn(root);
  return {
    sources: told.sources ?? sourcesOf(root),
    tests: told.tests ?? TESTS,
    notTried: told.notTried ?? NOT_TRIED,
    notCopied: told.notCopied ?? [],
    notInARun: told.notInARun ?? [],
  };
}
