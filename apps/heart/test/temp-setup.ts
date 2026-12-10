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
 * Turns off git's automatic maintenance for every git the run starts, the code under test's too. After a commit,
 * merge, fetch or push git starts `git maintenance run --auto --detach` (`gc --auto` before it), which outlives that
 * command and writes in .git: a test that removes the repository right after then fails at random (ENOTEMPTY).
 * Added after any GIT_CONFIG_* the environment already has, which stay.
 */
export function quietGit(env: NodeJS.ProcessEnv): void {
  let count = Number(env.GIT_CONFIG_COUNT ?? 0);
  for (const [key, value] of [
    ["maintenance.auto", "false"],
    ["gc.auto", "0"],
  ]) {
    env[`GIT_CONFIG_KEY_${count}`] = key;
    env[`GIT_CONFIG_VALUE_${count}`] = value;
    count++;
  }
  env.GIT_CONFIG_COUNT = String(count);
}

/**
 * Gives the run a unique id and its own temporary folder (principle 9: never fill the disk). Workers start after
 * this and inherit TMPDIR. A run killed before its teardown leaves one `boros-run-*` folder, which the janitor
 * removes after a day.
 */
export default function setup(project: TestProject): () => void {
  project.provide("tempRun", `t${randomBytes(4).toString("hex")}`);
  quietGit(process.env);
  const teardown = isolateTemp(tmpdir(), process.env);
  // Never the developer's ~/.config/boros/config.yaml: a file in the run's folder, absent unless a test writes it.
  process.env.BOROS_CONFIG = join(tmpdir(), "config.yaml");
  return teardown;
}
