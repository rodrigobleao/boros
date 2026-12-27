import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

export function readEverythingIn(place: string): Record<string, string> | undefined {
  if (!existsSync(place)) return undefined;
  const entries = readdirSync(place, { recursive: true, withFileTypes: true });
  const contents = entries.map((entry): [string, string] => {
    const path = join(entry.parentPath, entry.name);
    return [relative(place, path), entry.isDirectory() ? "a folder" : readFileSync(path, "latin1")];
  });
  return Object.fromEntries(contents);
}
