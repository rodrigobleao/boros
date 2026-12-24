import { readFileSync } from "node:fs";
import { join } from "node:path";

export type RepositoryFiles = Readonly<{ root: string; paths: readonly string[] }>;

const SOURCE_FILE_ENDINGS = [".ts", ".mts", ".mjs", ".js"];

export function isSourcePath(path: string): boolean {
  return SOURCE_FILE_ENDINGS.some((ending) => path.endsWith(ending));
}

export function readTextOfRepositoryFile(repository: RepositoryFiles, path: string): string {
  return readFileSync(join(repository.root, path), "utf8");
}
