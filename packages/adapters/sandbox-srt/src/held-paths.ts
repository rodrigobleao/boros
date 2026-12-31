import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { foldPathName, type Isolation } from "@boros/application";
import {
  followPathToItsPlace,
  goesThroughAnyFolder,
  type KnownPlaces,
  learnPlacesOfPaths,
  liesInFolder,
  type PathHeldToPlace,
  refusePathThatLeadsElsewhere,
  refuseWhatIsNoRealFolder,
} from "@boros/jobs";

const WORKSPACE_LINK = ".git";

export type PathsOfJob = {
  readonly workspace: string;
  readonly dir: string;
  readonly temp: string;
  readonly repository: string;
  readonly patch: string | undefined;
};

export type PathsOpenedForJob = Readonly<
  Record<"denyRead" | "allowRead" | "allowWrite" | "denyWrite", readonly string[]>
>;

export type KnownBeforeAnyCommand = {
  readonly places?: KnownPlaces;
  readonly recordOfPlaces?: Readonly<Record<string, string>>;
  readonly foldersRelativePathsStartIn?: readonly string[];
};

type PathToJudge = Omit<PathHeldToPlace, "place" | "record">;
type HeldPlace = Pick<PathHeldToPlace, "place" | "record">;

function bothNamesNow(path: string): string[] {
  try {
    const real = realpathSync(path);
    return real === path ? [path] : [path, real];
  } catch {
    return [path];
  }
}

function makeFolderIfNothingIsThere(folder: string): void {
  if (lstatSync(folder, { throwIfNoEntry: false }) === undefined) mkdirSync(folder, { recursive: true });
}

export class HeldPaths {
  private readonly isolation: Isolation;
  private readonly home: string;
  private readonly places: Map<string, string | null>;
  private readonly recordOfPlaces: Readonly<Record<string, string>>;

  constructor(
    isolation: Isolation,
    home: string,
    { places, recordOfPlaces = {}, foldersRelativePathsStartIn = [resolve()] }: KnownBeforeAnyCommand,
  ) {
    this.recordOfPlaces = recordOfPlaces;
    this.isolation = isolation;
    this.home = home;
    const { writablePaths, readablePaths, deniedReadPaths, protectedPaths } = isolation;
    const namesOf = (paths: readonly string[]) => this.namesFromEach(foldersRelativePathsStartIn, paths);
    this.places = new Map(Object.entries({ ...learnPlacesOfPaths(namesOf(writablePaths)), ...places }));
    const named = namesOf([...readablePaths, ...deniedReadPaths, ...protectedPaths]);
    this.learnPathsThatCommandsMayMove([home, ...named]);
  }

  private namesFromEach(starts: readonly string[], paths: readonly string[]): string[] {
    return paths.flatMap((path) => {
      const name = foldPathName(path, this.home);
      return [...new Set(starts.map((start) => resolve(start, name)))];
    });
  }

  private learnPathsThatCommandsMayMove(paths: readonly string[]): void {
    const changeable = [...this.places].flat().filter((folder) => folder !== null);
    for (const path of paths) {
      const way = followPathToItsPlace(path);
      if (goesThroughAnyFolder(way, changeable) && !this.places.has(path)) this.places.set(path, way.place);
    }
  }

  private placeHeldFor(path: string): HeldPlace | undefined {
    const above = [...this.places]
      .flatMap(([name, place]) => {
        const record = this.recordOfPlaces[name];
        return [{ name, place, record }, ...(place === null ? [] : [{ name: place, place, record }])];
      })
      .filter(({ name }) => liesInFolder(path, name))
      .toSorted((one, other) => other.name.length - one.name.length)[0];
    if (above === undefined) return undefined;
    const { name, place, record } = above;
    return { place: place && join(place, relative(name, path)), record };
  }

  private namesHeldFor(path: string): string[] {
    const held = this.placeHeldFor(path);
    if (held === undefined) return bothNamesNow(path);
    const { place } = held;
    return place === null || place === path ? [path] : [path, place];
  }

  private pathsNamedInPolicy(
    paths: readonly string[],
    workspace: string,
    namedIn: PathHeldToPlace["namedIn"] = "the policy",
  ): PathToJudge[] {
    return paths.flatMap((named) => {
      const name = foldPathName(named, this.home);
      const fromWorkspace = resolve(workspace, name);
      // why: the runtime reads a relative path from the workspace, which is opened already, and a link that a command left at that name would open what it leads to; held by "reads a relative path from the workspace too, and opens nothing more for one that lies in it"
      const beside = liesInFolder(fromWorkspace, workspace) ? [] : [fromWorkspace];
      const inEachReading = name.startsWith("/") ? [name] : [resolve(name), ...beside];
      return inEachReading.map((path) => ({ named, path, namedIn }));
    });
  }

  private refuseWritablePathsMoved(paths: readonly PathToJudge[]): void {
    for (const each of paths)
      refusePathThatLeadsElsewhere({ ...each, ...(this.placeHeldFor(each.path) ?? { place: null }) });
  }

  private refuseHeldPathsMoved(paths: readonly PathToJudge[]): void {
    for (const each of paths) {
      const held = this.placeHeldFor(each.path);
      if (held !== undefined) refusePathThatLeadsElsewhere({ ...each, ...held });
    }
  }

  private refuseFoldersOfJobMoved({ workspace, temp }: PathsOfJob): void {
    this.refuseFolderOfBorosMoved(workspace);
    makeFolderIfNothingIsThere(temp);
    this.refuseFolderOfBorosMoved(temp);
  }

  private refuseFolderOfBorosMoved(folder: string): void {
    const held = this.placeHeldFor(folder);
    refuseWhatIsNoRealFolder(folder, held?.place, held?.record);
  }

  private pathsToClose({ workspace, repository, patch }: PathsOfJob): PathToJudge[] {
    const { deniedReadPaths, protectedPaths } = this.isolation;
    return [
      { named: this.home, path: this.home },
      { named: repository, path: repository, namedIn: "the project file" },
      ...(patch === undefined ? [] : [{ named: patch, path: patch }]),
      ...this.pathsNamedInPolicy(deniedReadPaths, workspace),
      ...this.pathsNamedInPolicy(protectedPaths, workspace, "the policy or the project file"),
    ];
  }

  private namesToDenyInEachReading(paths: readonly string[], workspace: string): string[] {
    return this.namesFromEach([resolve(), workspace], paths).flatMap((path) => this.namesHeldFor(path));
  }

  openPathsForJob(job: PathsOfJob): PathsOpenedForJob {
    const { workspace, dir, temp, repository, patch } = job;
    const { writablePaths, readablePaths, deniedReadPaths, protectedPaths } = this.isolation;
    const namesOf = (paths: readonly string[]) => paths.flatMap((path) => this.namesHeldFor(path));
    const denied = this.namesToDenyInEachReading(deniedReadPaths, workspace);
    const isOpened = (path: string) =>
      !this.namesHeldFor(path).some((name) => denied.some((folder) => liesInFolder(name, folder)));

    const writable = this.pathsNamedInPolicy(writablePaths, workspace);
    this.refuseWritablePathsMoved(writable);
    this.refuseHeldPathsMoved(this.pathsToClose(job));
    const named = this.pathsNamedInPolicy(readablePaths, workspace);
    const readable = named.filter(({ path }) => isOpened(path));
    this.refuseHeldPathsMoved(readable);
    this.refuseFoldersOfJobMoved(job);

    const patchOfRound = patch === undefined ? [] : [patch];
    const openedInPolicy = [...readable, ...writable].map(({ path }) => path);
    return {
      denyRead: [...this.namesHeldFor(this.home), ...denied],
      allowRead: namesOf([workspace, dir, repository, ...openedInPolicy, ...patchOfRound].filter(isOpened)),
      allowWrite: namesOf([workspace, temp, ...writable.map(({ path }) => path)]),
      denyWrite: [
        ...namesOf([join(workspace, WORKSPACE_LINK), repository, ...patchOfRound]),
        ...this.namesToDenyInEachReading(protectedPaths, workspace),
      ],
    };
  }
}
