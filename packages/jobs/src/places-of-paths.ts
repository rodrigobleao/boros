import { lstatSync, readlinkSync, type Stats } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { failedWith } from "@boros/kernel";

const MOST_LINKS_ON_ONE_WAY = 40;
const BELOW_A_FILE_CODE = "ENOTDIR";

export type KnownPlaces = Readonly<Record<string, string | null>>;

export type WayToPlace = {
  readonly place: string | null;
  readonly locations: readonly string[];
};

export class PathLeadsElsewhere extends Error {}

function lookAtNameItself(location: string): Stats | undefined {
  try {
    return lstatSync(location, { throwIfNoEntry: false });
  } catch (error) {
    if (failedWith(error, BELOW_A_FILE_CODE)) return undefined;
    throw error;
  }
}

function targetIfLink(location: string): string | undefined {
  return lookAtNameItself(location)?.isSymbolicLink() ? readlinkSync(location) : undefined;
}

function followNamesFromRoot(names: string[], locations: string[]): string | null {
  let place = "/";
  let links = 0;
  for (let name = names.shift(); name !== undefined; name = names.shift()) {
    if (name === "" || name === ".") continue;
    if (name === "..") {
      place = dirname(place);
      continue;
    }
    const location = place === "/" ? `/${name}` : `${place}/${name}`;
    locations.push(location);
    const target = targetIfLink(location);
    if (target === undefined) {
      place = location;
      continue;
    }
    links += 1;
    if (links > MOST_LINKS_ON_ONE_WAY) return null;
    if (target.startsWith("/")) place = "/";
    // why: the system reads the .. of a link from the real folder it reached, and resolve() reads it from the names; held by "reads the .. in a link from the real folder it reached, as the system does"
    names.unshift(...target.split("/"));
  }
  return place;
}

export function followPathToItsPlace(path: string): WayToPlace {
  const locations: string[] = [];
  try {
    return { place: followNamesFromRoot(resolve(path).split("/"), locations), locations };
  } catch {
    return { place: null, locations };
  }
}

export function liesInFolder(path: string, folder: string): boolean {
  const way = relative(folder, path);
  return way !== ".." && !way.startsWith(`..${sep}`);
}

export function goesThroughAnyFolder({ locations }: WayToPlace, folders: readonly string[]): boolean {
  return locations.some((location) => folders.some((folder) => liesInFolder(location, folder)));
}

export function learnPlacesOfPaths(paths: readonly string[]): KnownPlaces {
  return Object.fromEntries(paths.map((path) => [resolve(path), followPathToItsPlace(path).place]));
}

export type PathHeldToPlace = {
  readonly named: string;
  readonly path: string;
  readonly place: string | null;
  readonly namedIn?: "the policy" | "the project file" | "the policy or the project file" | undefined;
  readonly record?: string | undefined;
};

export type PlaceHeld = Pick<PathHeldToPlace, "place" | "record">;

export type PlacesOnRecord = {
  readonly places: KnownPlaces;
  readonly recordOfPlaces: Readonly<Record<string, string>>;
};

export function findPlaceHeldForPath(
  path: string,
  { places, recordOfPlaces }: PlacesOnRecord,
): PlaceHeld | undefined {
  const above = Object.entries(places)
    .flatMap(([name, place]) => {
      const record = recordOfPlaces[name];
      return [{ name, place, record }, ...(place === null ? [] : [{ name: place, place, record }])];
    })
    .filter(({ name }) => liesInFolder(path, name))
    .toSorted((one, other) => other.name.length - one.name.length)[0];
  if (above === undefined) return undefined;
  const { name, place, record } = above;
  return { place: place && join(place, relative(name, path)), record };
}

export function liesInWorkspaceByItsName(name: string, workspace: string): boolean {
  return !isAbsolute(name) && liesInFolder(resolve(workspace, name), workspace);
}

export function listReadingsOfName(name: string, workspace: string): string[] {
  if (isAbsolute(name)) return [name];
  // why: the runtime reads a relative path from the workspace, which is opened already, and a link that a command left at that name would open what it leads to; held by "reads a relative path from the workspace too, and opens nothing more for one that lies in it"
  const beside = liesInWorkspaceByItsName(name, workspace) ? [] : [resolve(workspace, name)];
  return [resolve(name), ...beside];
}

type RemediesOfPath = Pick<PathHeldToPlace, "namedIn" | "record">;

function sayWhatToDoWithoutPlace({ namedIn, record }: RemediesOfPath): string {
  const nameItsRealPath = namedIn && `name its real path in ${namedIn}`;
  if (record === undefined)
    return `put the folder back, or ${nameItsRealPath ? `${nameItsRealPath} and ` : ""}start boros again`;
  const orNameIt = nameItsRealPath ? `, or ${nameItsRealPath},` : "";
  return `put the folder back and remove ${record}${orNameIt} and start boros again`;
}

function sayWhatToDoIfMoved({ namedIn, record }: RemediesOfPath): string {
  const nameItsRealPath = namedIn && `name its real path in ${namedIn}`;
  if (record === undefined)
    return nameItsRealPath ? `, or, if you moved it, ${nameItsRealPath} and start boros again` : "";
  const keepOldName = nameItsRealPath
    ? `${nameItsRealPath}, or remove ${record} to keep the old name,`
    : `remove ${record}`;
  return `, or, if you moved it, ${keepOldName} and start boros again`;
}

export function refusePathThatLeadsElsewhere(held: PathHeldToPlace): void {
  const { named, path, place, record } = held;
  const whenLearned = record === undefined ? "when boros started" : "when boros first saw that name";
  if (place === null)
    throw new PathLeadsElsewhere(
      `${named}: ${sayWhatToDoWithoutPlace(held)}. Where it leads could not be told ${whenLearned}, so no command is started.`,
    );
  if (followPathToItsPlace(path).place === place) return;
  throw new PathLeadsElsewhere(
    `${named}: put the folder back at ${place}${sayWhatToDoIfMoved(held)}. It no longer leads there, as it did ${whenLearned}, so no command is started.`,
  );
}

export function refuseWhatIsNoRealFolder(
  path: string,
  place: string | null | undefined,
  record?: string,
): void {
  const isFolder = lookAtNameItself(path)?.isDirectory() === true;
  if (isFolder && (place === undefined || followPathToItsPlace(path).place === place)) return;
  const orIfMoved =
    isFolder && record !== undefined
      ? `, or, if you moved a folder above it, remove ${record} and start boros again`
      : "";
  throw new PathLeadsElsewhere(
    `${path}: take away what is there and put the folder back${orIfMoved}. boros made a real folder there and a command may write in it, but what is there now is no folder or leads elsewhere, so no command is started.`,
  );
}

export function refuseWhatIsNoRealFile(path: string, place: string | null): void {
  const isFile = lookAtNameItself(path)?.isFile() === true;
  if (isFile && followPathToItsPlace(path).place === place) return;
  throw new PathLeadsElsewhere(
    `${path}: take away what is there and start the work again, and boros writes the file anew. boros made a real file there, but what is there now is no file or leads elsewhere, so no command is started.`,
  );
}
