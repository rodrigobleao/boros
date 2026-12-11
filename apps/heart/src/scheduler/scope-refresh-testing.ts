import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tempDir } from "../../test/temp";
import type { PathFate, ScopeHistory } from "./scope-refresh";

/** Test helpers for the scope refresh (FIX-107): temporary repositories whose history splits and moves files. */

export interface TempRepo {
  dir: string;
  git: (...args: string[]) => string;
  write: (path: string, content: string) => void;
  remove: (path: string) => void;
  /** Commit everything; resolves with the commit's sha. */
  commit: (message: string) => string;
}

/** A temporary repository on `main`, with helpers to write, delete and commit files. */
export function tempRepo(name: string): TempRepo {
  const dir = tempDir(name);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString().trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  git("config", "commit.gpgsign", "false");
  return {
    dir,
    git,
    write(path: string, content: string) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    },
    remove(path: string) {
      rmSync(join(dir, path));
    },
    commit(message: string): string {
      git("add", "-A");
      git("commit", "-q", "-m", message);
      return git("rev-parse", "HEAD");
    },
  };
}

/** `count` distinct lines of code named after `tag`, long enough to be told apart. */
export function lines(tag: string, count: number, from = 0): string[] {
  return Array.from(
    { length: count },
    (_, i) => `export const ${tag}Value${i + from} = "${tag}-${i + from}";`,
  );
}

/** A file's text from groups of lines. */
export function text(...parts: string[][]): string {
  return `${parts.flat().join("\n")}\n`;
}

/** A default branch where each listed path met the given fate; any other path is unchanged. */
export function fakeHistory(fates: Record<string, PathFate>, assembled: string[] = []): ScopeHistory {
  return {
    fate: async (path) => fates[path] ?? { kind: "unchanged" },
    assembled: (path) => assembled.includes(path),
  };
}
