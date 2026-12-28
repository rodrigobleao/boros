import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

// why: the data folder holds the database, the tokens and the logs, which no other user of the machine may read; held by "makes a missing data folder that only its owner may enter"
export const DATA_FOLDER_MODE = 0o700;

/** The nearest folder above a path that is there. The root of the system always is. */
export function nearestAbove(path: string): string {
  const above = dirname(path);
  return existsSync(above) ? above : nearestAbove(above);
}

/**
 * Makes the data folder, private to its owner. A folder that is already there keeps the mode its owner gave it,
 * and the missing folders above it are made as any other folder is: others may have to pass through them.
 */
export function makeDataFolder(dataDir: string): void {
  // why: a recursive mkdir gives its mode to every folder it makes, not to the last alone; held by "makes the missing folders above it as any other folder, not private"
  mkdirSync(dirname(dataDir), { recursive: true });
  mkdirSync(dataDir, { recursive: true, mode: DATA_FOLDER_MODE });
}
