import { createHash } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { type Isolation, listNamesOfPath, saidBy } from "@boros/application";
import {
  followPathToItsPlace,
  goesThroughAnyFolder,
  type KnownPlaces,
  liesInFolder,
  writeWhole,
} from "@boros/jobs";
import { failedWith, isAbsence, PRESENT_CODE } from "@boros/kernel";
import { z } from "zod";
import { EVIDENCE_FOLDER, KNOWN_PLACES_FOLDER, WORKSPACES_FOLDER } from "../constants.ts";
import { DATA_FOLDER_MODE, makeDataFolder } from "./folders.ts";
import { parsedJson } from "./instance-lock.ts";
import {
  foldersRelativePathsStartIn,
  type InstallationToIsolate,
  isolationOfInstallation,
} from "./settings.ts";

const WholePathSchema = z.string().startsWith("/");

const RecordOfPlaceSchema = z.object({ name: WholePathSchema, place: WholePathSchema.nullable() }).readonly();

class RecordOfPlaceUnusable extends Error {}

type NamesToKnow = {
  readonly openedToWrite: readonly string[];
  readonly others: readonly string[];
};

type PlacesFound = { readonly recorded: KnownPlaces; readonly unwritten: KnownPlaces };

export type PlacesKept =
  | {
      readonly kind: "known";
      readonly places: KnownPlaces;
      readonly recordOfPlaces: Readonly<Record<string, string>>;
    }
  | { readonly kind: "unusable"; readonly why: string };

function listNamesToKnow(
  { writablePaths, readablePaths, deniedReadPaths, protectedPaths }: Isolation,
  { dataDir, machine: { home }, repositories }: InstallationToIsolate,
): NamesToKnow {
  const machine = { home, foldersRelativePathsStartIn: foldersRelativePathsStartIn(dataDir) };
  const wholeNamesOf = (paths: readonly string[]) =>
    paths.flatMap((path) => listNamesOfPath(path, machine)).filter((name) => name.startsWith("/"));
  const foldersOfBoros = [WORKSPACES_FOLDER, EVIDENCE_FOLDER].map((name) => resolve(dataDir, name));
  return {
    openedToWrite: [...foldersOfBoros, ...wholeNamesOf(writablePaths)],
    others: wholeNamesOf([home, ...readablePaths, ...deniedReadPaths, ...protectedPaths, ...repositories]),
  };
}

function fileOfRecordedPlace(dataDir: string, name: string): string {
  const digest = createHash("sha256").update(name).digest("hex");
  return join(dataDir, KNOWN_PLACES_FOLDER, `${digest}.json`);
}

function refuseUnreadableRecord(file: string, name: string, why: string): never {
  throw new RecordOfPlaceUnusable(
    `${file}: mend this file, or see that ${name} leads where it should and remove the file, and start boros again. It keeps where that path led when boros first saw it, and it cannot be read, so no command is started: ${why}`,
  );
}

function readRecordedPlace(dataDir: string, name: string): string | null | undefined {
  const file = fileOfRecordedPlace(dataDir, name);
  let text: string;
  try {
    text = readFileSync(file).toString();
  } catch (failure) {
    if (isAbsence(failure)) return undefined;
    return refuseUnreadableRecord(file, name, saidBy(failure));
  }
  const read = RecordOfPlaceSchema.safeParse(parsedJson(text));
  if (!read.success || read.data.name !== name)
    return refuseUnreadableRecord(file, name, "it does not hold the place of that path.");
  return read.data.place;
}

function placeBeforeFolderAboveMoved(name: string, recorded: KnownPlaces): string | null {
  for (const [folder, place] of Object.entries(recorded)) {
    const hasMoved = place !== null && followPathToItsPlace(folder).place !== place;
    if (hasMoved && liesInFolder(name, folder)) return join(place, relative(folder, name));
  }
  return followPathToItsPlace(name).place;
}

function findPlacesOfNames(dataDir: string, { openedToWrite, others }: NamesToKnow): PlacesFound {
  const recorded: Record<string, string | null> = {};
  for (const name of [...openedToWrite, ...others]) {
    const place = readRecordedPlace(dataDir, name);
    if (place !== undefined) recorded[name] = place;
  }
  const unwritten: Record<string, string | null> = {};
  const learnUnlessRecorded = (name: string) => {
    if (recorded[name] === undefined) unwritten[name] = placeBeforeFolderAboveMoved(name, recorded);
  };
  openedToWrite.forEach(learnUnlessRecorded);
  // why: a path that goes through a folder new to the record is learned in the next pass, once that folder is on record; held by "holds each path to read, denied or protected, and each repository, that goes through such a folder, and no other"
  const changeable = openedToWrite.flatMap((name) => [name, recorded[name] ?? name]);
  others
    .filter((name) => goesThroughAnyFolder(followPathToItsPlace(name), changeable))
    .forEach(learnUnlessRecorded);
  return { recorded, unwritten };
}

function writePlaceUnlessRecorded(dataDir: string, name: string, place: string | null): void {
  const file = fileOfRecordedPlace(dataDir, name);
  const draft = `${file}.${process.pid}`;
  try {
    makeDataFolder(dataDir);
    mkdirSync(join(dataDir, KNOWN_PLACES_FOLDER), { recursive: true, mode: DATA_FOLDER_MODE });
    writeWhole(draft, { name, place });
    linkSync(draft, file);
  } catch (failure) {
    if (failedWith(failure, PRESENT_CODE)) return;
    throw new RecordOfPlaceUnusable(
      `${file}: let boros write this file and start boros again. It is to keep where ${name} leads before any command runs, and it could not be written, so no command is started: ${saidBy(failure)}`,
    );
  } finally {
    rmSync(draft, { force: true });
  }
}

function useRecordOrAnswerWhy<Answer>(use: () => Answer, answerWhy: (why: string) => Answer): Answer {
  try {
    return use();
  } catch (failure) {
    if (failure instanceof RecordOfPlaceUnusable) return answerWhy(failure.message);
    throw failure;
  }
}

type PlacesToKeep = {
  readonly dataDir: string;
  readonly names: NamesToKnow;
  readonly refusePlacesOpened: (places: KnownPlaces) => void;
};

function writePlacesUntilAllAreRecorded(
  { dataDir, names, refusePlacesOpened }: PlacesToKeep,
  writtenJustBefore: readonly string[] = [],
): KnownPlaces {
  const { recorded, unwritten } = findPlacesOfNames(dataDir, names);
  refusePlacesOpened({ ...recorded, ...unwritten });
  const toWrite = Object.entries(unwritten);
  if (toWrite.length === 0) return recorded;
  for (const [name, place] of toWrite) {
    if (writtenJustBefore.includes(name))
      refuseUnreadableRecord(fileOfRecordedPlace(dataDir, name), name, "what is there is no file.");
    writePlaceUnlessRecorded(dataDir, name, place);
  }
  // why: another boros may have written a name first, and its place is then the one of both; held by "are those of the other boros when it writes a name first, and are judged again"
  return writePlacesUntilAllAreRecorded({ dataDir, names, refusePlacesOpened }, Object.keys(unwritten));
}

function keepPlacesOfNames(toKeep: PlacesToKeep): PlacesKept {
  return useRecordOrAnswerWhy<PlacesKept>(
    () => {
      const places = writePlacesUntilAllAreRecorded(toKeep);
      const files = Object.keys(places).map((name) => [name, fileOfRecordedPlace(toKeep.dataDir, name)]);
      return { kind: "known", places, recordOfPlaces: Object.fromEntries(files) };
    },
    (why) => ({ kind: "unusable", why }),
  );
}

function lookAtPlacesWithoutWriting(dataDir: string, names: NamesToKnow): KnownPlaces {
  return useRecordOrAnswerWhy<KnownPlaces>(
    () => {
      const { recorded, unwritten } = findPlacesOfNames(dataDir, names);
      return { ...recorded, ...unwritten };
    },
    () => ({}),
  );
}

function placeKnownOrFollowed(places: KnownPlaces): (wholeName: string) => string | null {
  return (wholeName) => {
    const known = places[wholeName];
    return known === undefined ? followPathToItsPlace(wholeName).place : known;
  };
}

export function isolationWhereLinksLead(policy: Isolation, installation: InstallationToIsolate): Isolation {
  const names = listNamesToKnow(isolationOfInstallation(policy, installation), installation);
  const places = lookAtPlacesWithoutWriting(installation.dataDir, names);
  return isolationOfInstallation(policy, { ...installation, placeOf: placeKnownOrFollowed(places) });
}

export function isolationWithPlacesKept(
  policy: Isolation,
  installation: InstallationToIsolate,
): { readonly isolation: Isolation; readonly kept: PlacesKept } {
  const isolation = isolationOfInstallation(policy, installation);
  const names = listNamesToKnow(isolation, installation);
  const refusePlacesOpened = (places: KnownPlaces) => {
    isolationOfInstallation(policy, { ...installation, placeOf: placeKnownOrFollowed(places) });
  };
  const kept = keepPlacesOfNames({ dataDir: installation.dataDir, names, refusePlacesOpened });
  return { isolation, kept };
}
