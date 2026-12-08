import { execFileSync } from "node:child_process";

/** How long a repository's file list is trusted before it is read again. */
export const REPO_FILES_TTL_MS = 5 * 60_000;

/**
 * The files tracked in a repository's checkout, cached per path: the scheduler looks for exclusive files (migrations)
 * inside folder scopes with them (FIX-87). A checkout that cannot be listed gives null, and its folders count as
 * holding an exclusive file.
 */
export class RepoFiles {
  private readonly cache = new Map<string, { at: number; files: string[] | null }>();

  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly warn: (message: string) => void = () => {},
    private readonly list: (path: string) => string[] = gitTrackedFiles,
  ) {}

  /** The tracked files of the checkout at `path`, or null when it cannot be listed. */
  files(path: string): string[] | null {
    const t = this.now().getTime();
    const hit = this.cache.get(path);
    if (hit && t - hit.at < REPO_FILES_TTL_MS) return hit.files;
    let files: string[] | null;
    try {
      files = this.list(path);
    } catch (e) {
      this.warn(
        `Cannot list the files of ${path} for the scheduler (folders there count as holding migrations): ${e instanceof Error ? e.message : String(e)}`,
      );
      files = null;
    }
    this.cache.set(path, { at: t, files });
    return files;
  }

  /** A merge changed the files: read them again next time. */
  invalidate(): void {
    this.cache.clear();
  }
}

/** `git ls-files` in a checkout. */
export function gitTrackedFiles(path: string): string[] {
  return execFileSync("git", ["ls-files", "-z"], { cwd: path, maxBuffer: 64 * 1024 * 1024, stdio: "pipe" })
    .toString()
    .split("\0")
    .filter((f) => f !== "");
}
