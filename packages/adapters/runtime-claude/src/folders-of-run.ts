import { homedir } from "node:os";
import { foldPathName, NO_PLACE_KNOWN, type RunRequest, saidBy } from "@boros/application";
import {
  findPlaceHeldForPath,
  followPathToItsPlace,
  goesThroughAnyFolder,
  liesInWorkspaceByItsName,
  listReadingsOfName,
  type PathHeldToPlace,
  PathLeadsElsewhere,
  type PlaceHeld,
  refusePathThatLeadsElsewhere,
  refuseWhatIsNoRealFolder,
} from "@boros/jobs";

type PathToJudge = Omit<PathHeldToPlace, "place" | "record">;

export type ExplainWhyNoCommandStarts = () => string | undefined;

function readHomeOfSession({ environment }: RunRequest): string {
  return environment["HOME"] ?? homedir();
}

function findPlaceOnRecord({ knownPlaces }: RunRequest, path: string): PlaceHeld | undefined {
  return findPlaceHeldForPath(path, knownPlaces ?? NO_PLACE_KNOWN);
}

export function leaveOutPathsInsideWorkspace(request: RunRequest, paths: readonly string[]): string[] {
  const home = readHomeOfSession(request);
  return paths.filter((path) => !liesInWorkspaceByItsName(foldPathName(path, home), request.workspace.path));
}

function listReadingsOfPolicyPath(request: RunRequest, named: string): string[] {
  return listReadingsOfName(foldPathName(named, readHomeOfSession(request)), request.workspace.path);
}

function listPathsToJudge(
  request: RunRequest,
  paths: readonly string[],
  namedIn: PathHeldToPlace["namedIn"],
): PathToJudge[] {
  return paths.flatMap((named) =>
    listReadingsOfPolicyPath(request, named).map((path) => ({ named, path, namedIn })),
  );
}

function refuseNameUnlikeItsPlace({ named, path, namedIn }: PathToJudge): void {
  if (followPathToItsPlace(path).place === path) return;
  throw new PathLeadsElsewhere(
    `${named}: put a real folder there, or name its real path in ${namedIn}, and start boros again. Where it led before any command ran is not on record, and its name is not its real path now, so no command is started.`,
  );
}

function refuseFoldersOpenedThatMoved(request: RunRequest): void {
  for (const each of listPathsToJudge(request, request.isolation.writablePaths, "the policy")) {
    const held = findPlaceOnRecord(request, each.path);
    if (held === undefined) refuseNameUnlikeItsPlace(each);
    else refusePathThatLeadsElsewhere({ ...each, ...held });
  }
}

function refuseOtherPathsMovedByCommands(request: RunRequest): void {
  const { writablePaths, readablePaths, deniedReadPaths, protectedPaths } = request.isolation;
  const changeable = writablePaths.flatMap((named) => listReadingsOfPolicyPath(request, named));
  const others = [
    ...listPathsToJudge(request, [...readablePaths, ...deniedReadPaths], "the policy"),
    ...listPathsToJudge(request, protectedPaths, "the policy or the project file"),
  ];
  for (const each of others) {
    const held = findPlaceOnRecord(request, each.path);
    if (held !== undefined) refusePathThatLeadsElsewhere({ ...each, ...held });
    else if (goesThroughAnyFolder(followPathToItsPlace(each.path), changeable))
      refuseNameUnlikeItsPlace(each);
  }
}

function refuseWorkspaceMoved(request: RunRequest, placeAtStart: string | null): void {
  const { path } = request.workspace;
  // why: a round of asking works in the repository itself, which its owner may have named by a link and which no command may write; held by "starts in a repository that its owner named by a link, since no command may write there"
  if (request.isolation.protectedPaths.includes(path)) return;
  const held = findPlaceOnRecord(request, path) ?? { place: placeAtStart };
  try {
    refuseWhatIsNoRealFolder(path, held.place, held.record);
  } catch (failure) {
    if (failure instanceof PathLeadsElsewhere) throw failure;
    throw new PathLeadsElsewhere(
      `${path}: let boros look at this folder. It cannot tell what is there, so no command is started: ${saidBy(failure)}`,
    );
  }
}

export function watchFoldersOfRun(request: RunRequest): ExplainWhyNoCommandStarts {
  const placeOfWorkspaceAtStart = followPathToItsPlace(request.workspace.path).place;
  let why: string | undefined;
  return () => {
    if (why !== undefined) return why;
    try {
      refuseFoldersOpenedThatMoved(request);
      refuseOtherPathsMovedByCommands(request);
      refuseWorkspaceMoved(request, placeOfWorkspaceAtStart);
    } catch (failure) {
      why = saidBy(failure);
    }
    return why;
  };
}
