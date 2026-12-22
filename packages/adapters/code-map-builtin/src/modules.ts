/** What is known of one file of a project. */
export type FileFacts = {
  /** Where the file is, from the top of the project or from the folder of its module, with `/` between folders. */
  readonly path: string;
  /** How many lines it has. Nothing for a file that was not read as text. */
  readonly lines: number | undefined;
  /** The names it exports. None for a file that is not TypeScript or JavaScript. */
  readonly names: readonly string[];
};

/** A part of a project: a package or a top folder, with its files as paths from its own folder. */
export type Module = {
  /** The folder of the module from the top of the project, with `/` at its end. The top itself is `./`. */
  readonly name: string;
  readonly files: readonly FileFacts[];
};

/**
 * The files that make the folder they are in a package, in the languages that boros meets most. A
 * package is a module of its own wherever it is in the project.
 */
const PACKAGE_FILES = new Set(["package.json", "pyproject.toml", "Cargo.toml", "go.mod"]);

/** The module of the files that are in no folder. */
const TOP = "./";

const SEPARATOR = /\//g;

/** The folders above a file, from the top one down: `a` and `a/b` for `a/b/c.ts`. */
function foldersAbove(path: string): string[] {
  return [...path.matchAll(SEPARATOR)].map((cut) => path.slice(0, cut.index));
}

/**
 * The folder of the module that a file belongs to: the nearest package above it, or its top folder
 * when it is in no package. Nothing for a file at the top of the project. The top is never taken
 * for a package: a project that is one package would be one module, which says nothing of it.
 */
function homeOf(path: string, packages: ReadonlySet<string | undefined>): string | undefined {
  const above = foldersAbove(path);
  return above.findLast((folder) => packages.has(folder)) ?? above[0];
}

/** A file in its module, named from the folder of the module. */
function placedIn(file: FileFacts, home: string | undefined): { module: string; file: FileFacts } {
  if (home === undefined) return { module: TOP, file };
  return { module: `${home}/`, file: { ...file, path: file.path.slice(home.length + 1) } };
}

/**
 * The modules of a project, from its files named from the top. Modules and files come in the order
 * of the characters of their names, whatever order the files were given in, so that the same
 * project always gives the same modules.
 */
export function modulesOf(files: readonly FileFacts[]): Module[] {
  const known = new Map(files.map((file) => [file.path, file]));
  const sorted = [...known.keys()].sort().flatMap((path) => known.get(path) ?? []);
  const packages = new Set(
    sorted
      .filter((file) => PACKAGE_FILES.has(file.path.split("/").at(-1) ?? ""))
      .map((file) => foldersAbove(file.path).at(-1)),
  );
  const placed = Map.groupBy(
    sorted.map((file) => placedIn(file, homeOf(file.path, packages))),
    (one) => one.module,
  );
  return [...placed.keys()].sort().map((name) => ({
    name,
    files: (placed.get(name) ?? []).map((one) => one.file),
  }));
}
