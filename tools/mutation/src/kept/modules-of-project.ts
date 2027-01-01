import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, posix } from "node:path";
import { z } from "zod";
import { PACKAGE_FILE } from "../constants.ts";
import { filesIn } from "../runs/tree.ts";

type PackageInProject = { readonly folder: string; readonly exports: unknown };

export type ModulesOfProject = {
  readonly paths: ReadonlySet<string>;
  readonly packages: ReadonlyMap<string, readonly PackageInProject[]>;
  readonly locks: readonly string[];
  readonly packagesInLocks: ReadonlySet<string>;
};

const LOCK_FILES = ["pnpm-lock.yaml", "package-lock.json"];

const NAME_OF_PACKAGE_IN_LOCK = /(?<=[\s'"]|node_modules\/)(?:@[\w.~-]+\/)?[\w.~-]+(?=[:@'"])/g;

const FOLDER_OF_MOCKS = "__mocks__";

const ENDINGS_LEFT_OUT = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];

const PackageSchema = z.object({ name: z.string(), exports: z.unknown().optional() });

function readJsonOrNothing(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path).toString());
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function findPackagesByName(
  root: string,
  paths: ReadonlySet<string>,
): ReadonlyMap<string, readonly PackageInProject[]> {
  const packages = new Map<string, PackageInProject[]>();
  for (const path of paths) {
    if (posix.basename(path) !== PACKAGE_FILE) continue;
    const told = PackageSchema.safeParse(readJsonOrNothing(join(root, path)));
    if (!told.success) continue;
    const { name, exports } = told.data;
    packages.set(name, [...(packages.get(name) ?? []), { folder: posix.dirname(path), exports }]);
  }
  return packages;
}

export function findModulesOfProject(root: string, notCopied: readonly string[]): ModulesOfProject {
  const paths = new Set(filesIn(root, "", notCopied));
  const locks = LOCK_FILES.filter((file) => paths.has(file)).map((file) =>
    readFileSync(join(root, file)).toString(),
  );
  const packagesInLocks = new Set(
    locks.flatMap((lock) => [...lock.matchAll(NAME_OF_PACKAGE_IN_LOCK)].map(([name]) => name)),
  );
  return { paths, packages: findPackagesByName(root, paths), locks, packagesInLocks };
}

export function findFilesMeantByPath({ paths }: ModulesOfProject, path: string): string[] {
  if (paths.has(path)) return [path];
  const typescriptOfJavascript = path.replace(/js(x?)$/, "ts$1");
  const withEnding = ENDINGS_LEFT_OUT.flatMap((ending) => [`${path}${ending}`, `${path}/index${ending}`]);
  return [typescriptOfJavascript, ...withEnding].filter((meant) => paths.has(meant));
}

export function findMocksOfProject({ paths }: ModulesOfProject): string[] {
  return [...paths].filter((path) => path.split("/").includes(FOLDER_OF_MOCKS));
}

function listEveryPathUnder(target: unknown): string[] {
  if (typeof target === "string") return [target];
  return Object.values(Object(target)).flatMap(listEveryPathUnder);
}

function findPathsExportedAs(exports: unknown, asked: string): string[] {
  const [firstKey = ""] = Object.keys(Object(exports));
  const exported = new Map<string, unknown>(
    Object.entries(firstKey.startsWith(".") ? Object(exports) : { ".": exports }),
  );
  if (exported.has(asked)) return listEveryPathUnder(exported.get(asked));
  const patterns = [...exported].filter(([key]) => key.includes("*"));
  const matches = patterns.flatMap(([key, target]) => {
    const [before = "", after = ""] = key.split("*");
    if (!asked.startsWith(before) || !asked.endsWith(after)) return [];
    return [{ before, target, matched: asked.slice(before.length, asked.length - after.length) }];
  });
  const [closest] = matches.sort((one, other) => other.before.length - one.before.length);
  if (closest === undefined) return [];
  return listEveryPathUnder(closest.target).map((path) => path.replaceAll("*", () => closest.matched));
}

function nameOfPackageIn(module: string): string {
  const countOfParts = module.startsWith("@") ? 2 : 1;
  return module.split("/").slice(0, countOfParts).join("/");
}

function joinUnlessOneIsEmpty(lists: readonly (readonly string[])[]): string[] {
  return lists.some((list) => list.length === 0) ? [] : lists.flat();
}

export function findFilesOfNamedPackage(
  modules: ModulesOfProject,
  module: string,
): readonly string[] | undefined {
  const name = nameOfPackageIn(module);
  const packages = modules.packages.get(name);
  if (packages === undefined) return undefined;
  const filesOfEachPackage = packages.map(({ folder, exports }) => {
    const paths = findPathsExportedAs(exports, `.${module.slice(name.length)}`);
    return joinUnlessOneIsEmpty(paths.map((path) => findFilesMeantByPath(modules, posix.join(folder, path))));
  });
  return joinUnlessOneIsEmpty(filesOfEachPackage);
}

function isPackageInstalled(modules: ModulesOfProject, module: string): boolean {
  return isBuiltin(module) || modules.packagesInLocks.has(nameOfPackageIn(module));
}

export function findFilesOfImport(
  modules: ModulesOfProject,
  module: string,
  folder: string,
): readonly string[] | undefined {
  const files = module.startsWith(".")
    ? findFilesMeantByPath(modules, posix.join(folder, module))
    : findFilesOfNamedPackage(modules, module);
  if (files === undefined) return isPackageInstalled(modules, module) ? [] : undefined;
  return files.length === 0 ? undefined : files;
}
