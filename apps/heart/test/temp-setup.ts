import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
// The ProvidedContext type for `tempRun` is declared in ./temp.
import type {} from "./temp";

/** Folders in `dir` whose name starts with `prefix`. */
export function leftovers(dir: string, prefix: string): string[] {
  return readdirSync(dir).filter((name) => name.startsWith(prefix));
}

/**
 * Makes a folder inside `shared` and points TMPDIR at it, so that everything the run creates in "the temp folder",
 * under any name, lands there. The returned teardown removes it and throws when a `boros-*` folder was left in it:
 * the check sees only this run's folders, never those of a run next to it.
 */
export function isolateTemp(shared: string, env: { TMPDIR?: string }): () => void {
  const own = mkdtempSync(join(shared, "boros-run-"));
  const previous = env.TMPDIR;
  env.TMPDIR = own;
  return () => {
    if (previous === undefined) delete env.TMPDIR;
    else env.TMPDIR = previous;
    const left = leftovers(own, "boros-");
    rmSync(own, { recursive: true, force: true, maxRetries: 3 });
    if (left.length > 0)
      throw new Error(
        `heart tests left ${left.length} temporary folder(s) behind (${left.join(", ")}): create them with tempDir() or register them with removeLater() from test/temp.ts`,
      );
  };
}

/**
 * Gives the run a unique id and its own temporary folder (principle 9: never fill the disk). Workers start after
 * this and inherit TMPDIR. A run killed before its teardown leaves one `boros-run-*` folder, which the janitor
 * removes after a day.
 */
export default function setup(project: TestProject): () => void {
  project.provide("tempRun", `t${randomBytes(4).toString("hex")}`);
  return isolateTemp(tmpdir(), process.env);
}
