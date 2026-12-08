import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

/** Where eval runs keep their sessions' temporary folders, inside the state folder (`~/.boros/eval-tmp`). */
export function evalTempIn(home: string): string {
  return join(home, "eval-tmp");
}

/**
 * A temporary root for one eval run's sessions (ADR 0034). It is never the heart's session temp folder
 * (`~/.boros/tmp`): the running heart's janitor deletes every folder there that is not one of its own live sessions,
 * and an eval run's sessions live in another process. Call `remove` when the run ends.
 */
export function evalTempRoot(home: string): { path: string; remove: () => void } {
  const parent = evalTempIn(home);
  mkdirSync(parent, { recursive: true });
  const path = mkdtempSync(join(parent, "run-"));
  return { path, remove: () => rmSync(path, { recursive: true, force: true, maxRetries: 3 }) };
}
