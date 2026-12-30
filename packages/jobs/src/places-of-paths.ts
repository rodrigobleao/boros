import { lstatSync, readlinkSync, type Stats } from "node:fs";
import { dirname, resolve } from "node:path";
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

export function learnPlacesOfPaths(paths: readonly string[]): KnownPlaces {
  return Object.fromEntries(paths.map((path) => [resolve(path), followPathToItsPlace(path).place]));
}

export type PathHeldToPlace = {
  readonly named: string;
  readonly path: string;
  readonly place: string | null;
  readonly namedIn?: "the policy" | "the project file" | "the policy or the project file" | undefined;
};

export function refusePathThatLeadsElsewhere({ named, path, place, namedIn }: PathHeldToPlace): void {
  const nameItsRealPath = namedIn && `name its real path in ${namedIn} and start boros again`;
  if (place === null)
    throw new PathLeadsElsewhere(
      `${named}: put the folder back, or ${nameItsRealPath ?? "start boros again"}. Where it leads could not be told when boros started, so no command is started.`,
    );
  if (followPathToItsPlace(path).place === place) return;
  const orNameIt = nameItsRealPath === undefined ? "" : `, or, if you moved it, ${nameItsRealPath}`;
  throw new PathLeadsElsewhere(
    `${named}: put the folder back at ${place}${orNameIt}. It no longer leads there, as it did when boros started, so no command is started.`,
  );
}

export function refuseWhatIsNoRealFolder(path: string, place: string | null | undefined): void {
  const isFolder = lookAtNameItself(path)?.isDirectory() === true;
  if (isFolder && (place === undefined || followPathToItsPlace(path).place === place)) return;
  throw new PathLeadsElsewhere(
    `${path}: take away what is there and put the folder back. boros made a real folder there and a command may write in it, but what is there now is no folder or leads elsewhere, so no command is started.`,
  );
}
