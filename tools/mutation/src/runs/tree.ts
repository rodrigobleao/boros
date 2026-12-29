import { cpSync, existsSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { INSTALLED, PACKAGE_FILE } from "../constants.ts";
import { named, type Settings } from "../shared/settings.ts";

/** The folder where git keeps the history. It is never copied and never searched for tests. */
const HISTORY = ".git";

/** What a copy does not take from the root: the history, and the installed packages, which it borrows. */
const LEFT_BEHIND = new Set([HISTORY, INSTALLED]);

/**
 * Makes a copy of the files of a repository to try wrong changes in, so that several can be tried
 * at once and the files that are worked on are never touched.
 *
 * The packages that are installed at the root are borrowed through a link, not copied: they are
 * most of the size and nothing writes them. The folders of installed packages inside each package
 * are copied as they are. They hold only links, and the ones to the other packages of the
 * repository are relative, so in the copy they lead to the copy.
 *
 * What the patterns of `notCopied` name, as paths from the root, is left behind too: a project
 * says so of what no test reads and is large.
 */
export function copyTree(root: string, into: string, notCopied: readonly string[]): void {
  mkdirSync(into, { recursive: true });
  const taken = (path: string): boolean => !named(relative(root, path), notCopied);
  for (const name of readdirSync(root)) {
    if (LEFT_BEHIND.has(name)) continue;
    cpSync(join(root, name), join(into, name), { recursive: true, verbatimSymlinks: true, filter: taken });
  }
  symlinkSync(join(root, INSTALLED), join(into, INSTALLED));
}

/**
 * The folder of the package that a file belongs to, as a path from the root: the nearest folder
 * above the file that has a package file. A file that is in no package belongs to the root, "".
 */
export function packageOf(root: string, file: string): string {
  for (let folder = dirname(file); folder !== "." && folder !== "/"; folder = dirname(folder)) {
    if (existsSync(join(root, folder, PACKAGE_FILE))) return folder;
  }
  return "";
}

/**
 * The files under a folder that a copy takes, as paths from the root, in the order of their names.
 * The history and the installed packages are not looked into: nothing of the project is there. And
 * neither is what the patterns of `notCopied` name, which is in no copy.
 */
export function filesIn(root: string, folder: string, notCopied: readonly string[]): string[] {
  const found: string[] = [];
  const look = (inside: string): void => {
    for (const entry of readdirSync(join(root, inside), { withFileTypes: true })) {
      const path = join(inside, entry.name);
      if (named(path, notCopied)) continue;
      if (entry.isDirectory() && !LEFT_BEHIND.has(entry.name)) look(path);
      else if (entry.isFile()) found.push(path);
    }
  };
  look(folder);
  return found.sort();
}

/**
 * The test files under a folder: the files there that the project names as tests, and that a copy
 * takes. A test that is in no copy cannot be run in one.
 */
export function testFilesIn(root: string, folder: string, settings: Settings): string[] {
  return filesIn(root, folder, settings.notCopied).filter((file) => named(file, settings.tests));
}
