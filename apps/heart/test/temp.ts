import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, inject } from "vitest";

declare module "vitest" {
  export interface ProvidedContext {
    /** The id of this test run, given by test/temp-setup.ts. */
    tempRun: string;
  }
}

/**
 * Temporary folders for heart tests. Every folder is named after the test run (`boros-<run>-<name>-XXXXXX`) and
 * removed when the test file finishes, also when a test fails. They live in the run's own temporary folder
 * (test/temp-setup.ts), whose teardown checks that no `boros-*` folder remains (principle 9: never fill the disk).
 */

const made = new Set<string>();

/** The prefix every temporary folder of this test run starts with. */
export function runPrefix(run: string = inject("tempRun")): string {
  return `boros-${run}-`;
}

/** Creates a temporary folder that is removed when the test file finishes. */
export function tempDir(name: string): string {
  return removeLater(mkdtempSync(join(tmpdir(), `${runPrefix()}${name}-`)));
}

/** Removes a folder created by the code under test when the test file finishes. */
export function removeLater(dir: string): string {
  made.add(dir);
  return dir;
}

/** Removes every folder registered so far. */
export function removeTempDirs(): void {
  for (const dir of made) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  made.clear();
}

// Registered when a test file first imports this module: each file has its own module instance.
afterAll(removeTempDirs);
