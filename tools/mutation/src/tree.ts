import { cpSync, existsSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { INSTALLED, PACKAGE_FILE, TEST_SUFFIX } from "./constants.ts";

/** What a copy does not take from the root: the history, and the installed packages, which it borrows. */
const LEFT_BEHIND = new Set([".git", INSTALLED]);

/**
 * Makes a copy of the files of a repository to try wrong changes in, so that several can be tried
 * at once and the files that are worked on are never touched.
 *
 * The packages that are installed at the root are borrowed through a link, not copied: they are
 * most of the size and nothing writes them. The folders of installed packages inside each package
 * are copied as they are. They hold only links, and the ones to the other packages of the
 * repository are relative, so in the copy they lead to the copy.
 */
export function copyTree(root: string, into: string): void {
  mkdirSync(into, { recursive: true });
  for (const name of readdirSync(root)) {
    if (LEFT_BEHIND.has(name)) continue;
    cpSync(join(root, name), join(into, name), { recursive: true, verbatimSymlinks: true });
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

/** The test files under a folder, as paths from the root, in the order of their names. */
export function testFilesIn(root: string, folder: string): string[] {
  const found: string[] = [];
  const look = (inside: string): void => {
    for (const entry of readdirSync(join(root, inside), { withFileTypes: true })) {
      const path = join(inside, entry.name);
      if (entry.isDirectory() && entry.name !== INSTALLED) look(path);
      else if (entry.isFile() && entry.name.endsWith(TEST_SUFFIX)) found.push(path);
    }
  };
  look(folder);
  return found.sort();
}
