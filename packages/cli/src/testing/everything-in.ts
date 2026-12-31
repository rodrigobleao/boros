import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { KNOWN_PLACES_FOLDER } from "../constants.ts";

export function readEverythingIn(place: string): Record<string, string> | undefined {
  if (!existsSync(place)) return undefined;
  const entries = readdirSync(place, { recursive: true, withFileTypes: true });
  const contents = entries.map((entry): [string, string] => {
    const path = join(entry.parentPath, entry.name);
    return [relative(place, path), entry.isDirectory() ? "a folder" : readFileSync(path, "latin1")];
  });
  return Object.fromEntries(contents);
}

export function readEverythingButKnownPlaces(place: string): Record<string, string> | undefined {
  const contents = readEverythingIn(place);
  if (contents === undefined) return undefined;
  const isOfKnownPlaces = (path: string) => path.split(sep).includes(KNOWN_PLACES_FOLDER);
  return Object.fromEntries(Object.entries(contents).filter(([path]) => !isOfKnownPlaces(path)));
}
