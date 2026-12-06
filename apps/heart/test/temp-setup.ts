import { randomBytes } from "node:crypto";
import { readdirSync, rmSync } from "node:fs";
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
 * Gives the run a unique id for its temporary folders and, when the run ends, fails it if any folder with that
 * id is left behind (each one is removed first, so a leak never accumulates on disk).
 */
export default function setup(project: TestProject): () => void {
  const run = `t${randomBytes(4).toString("hex")}`;
  project.provide("tempRun", run);
  return () => {
    const prefix = `boros-${run}-`;
    const left = leftovers(tmpdir(), prefix);
    for (const name of left) rmSync(join(tmpdir(), name), { recursive: true, force: true, maxRetries: 3 });
    if (left.length > 0)
      throw new Error(
        `heart tests left ${left.length} temporary folder(s) behind (${left.join(", ")}): create them with tempDir() or register them with removeLater() from test/temp.ts`,
      );
  };
}
