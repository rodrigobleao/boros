import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import {
  countWithNoun,
  type Examinable,
  type Finding,
  foldPathName,
  type Installed,
  type Isolation,
  MAX_FINDINGS_OF_A_PART,
  splitIntoVisibleLines,
} from "@boros/application";
import {
  explainWhyFolderIsRefused,
  explainWhyPathIsRefused,
  findPlaceHeldForPath,
  followPathToItsPlace,
  isLinkItself,
  listReadingsOfName,
  type PathHeldToPlace,
  type PlacesOnRecord,
} from "@boros/jobs";
import { isAbsence, type StreamId, StreamIdSchema } from "@boros/kernel";
import { WORKSPACES_FOLDER } from "../constants.ts";
import type { Machine } from "../installation/doctor-files.ts";
import {
  lookAtPlacesOnRecord,
  type RecordNotRead,
  sayHowToMendRecordOf,
} from "../installation/known-places.ts";
import { workspaceOfAnyStream } from "../installation/settings.ts";

const NAME_OF_FINDING = "folders opened to write";

const OPENED_TO_WRITE = "a folder that the policy opens to write";
const OPENED_TO_READ =
  "a path that the policy opens to read, and that goes through a folder that commands may write,";

const LEFT_OUT_ADVICE = "Do what the findings before this one say, then look again: it shows the next ones.";

type PathOpened = PathHeldToPlace & { readonly opened: string };

type FoldersLookedAt = {
  readonly count: number;
  readonly newToBoros: readonly PathOpened[];
  readonly faults: readonly Finding[];
};

function writeAsSentence(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

function keepVisibleLines(lines: readonly string[]): string {
  // why: a command may have given a link a name that commands the terminal of whoever reads it; held by "shows where a link leads without what would command a terminal"
  return lines.flatMap(splitIntoVisibleLines).join("\n");
}

function sayWhereItLeadsNow(path: string): string[] {
  const { place } = followPathToItsPlace(path);
  return place === null || place === path ? [] : [`It leads to ${place} now.`];
}

function listPathsOpened(
  { writablePaths, readablePaths }: Isolation,
  onRecord: PlacesOnRecord,
  { dataDir, home }: { readonly dataDir: string; readonly home: string },
): PathOpened[] {
  const found = new Map<string, PathOpened>();
  const addEach = (paths: readonly string[], opened: string) => {
    for (const named of paths)
      for (const path of listReadingsOfName(foldPathName(named, home), workspaceOfAnyStream(dataDir))) {
        const held = findPlaceHeldForPath(path, onRecord);
        if (held === undefined || found.has(path)) continue;
        found.set(path, { named, path, namedIn: "the policy", opened, ...held });
      }
  };
  addEach(writablePaths, OPENED_TO_WRITE);
  addEach(readablePaths, OPENED_TO_READ);
  return [...found.values()];
}

function tellPathRefused(opened: PathOpened): Finding | undefined {
  const refusal = explainWhyPathIsRefused(opened);
  if (refusal === undefined) return undefined;
  return {
    name: NAME_OF_FINDING,
    where: opened.path,
    status: "wrong",
    seen:
      opened.place === null
        ? writeAsSentence(
            `where ${opened.opened} leads could not be told: no command that opens it will start`,
          )
        : writeAsSentence(
            `${opened.opened} no longer leads where it did when boros first saw it: no command that opens it will start`,
          ),
    said: keepVisibleLines([...sayWhereItLeadsNow(opened.path), refusal.why]),
    advice: writeAsSentence(refusal.whatToDoWithoutPaths),
  };
}

function tellPathThatIsLink({ path, opened, record }: PathOpened): Finding | undefined {
  if (record === undefined || !isLinkItself(path)) return undefined;
  return {
    name: NAME_OF_FINDING,
    where: path,
    status: "warn",
    seen: writeAsSentence(`${opened} leads where it did when boros first saw it, but is itself a link`),
    said: keepVisibleLines(sayWhereItLeadsNow(path)),
    advice:
      "Name its real path in the policy and start boros again: once that link leads elsewhere, no command that opens it will start.",
  };
}

function tellRecordNotRead({ file, why }: RecordNotRead): Finding {
  return {
    name: NAME_OF_FINDING,
    where: file,
    status: "wrong",
    seen: "The record of where a folder led when boros first saw it cannot be read: no command of a gate or a setup will start.",
    said: keepVisibleLines([why]),
    advice: writeAsSentence(sayHowToMendRecordOf("the path that it is of")),
  };
}

function listStreamsWithWorkspace(workspaces: string): StreamId[] {
  let names: string[];
  try {
    names = readdirSync(workspaces);
  } catch (failure) {
    if (isAbsence(failure)) return [];
    throw failure;
  }
  return names.flatMap((name) => StreamIdSchema.safeParse(name).data ?? []);
}

function tellWorkspaceRefused(path: string, stream: StreamId, onRecord: PlacesOnRecord): Finding | undefined {
  const held = findPlaceHeldForPath(path, onRecord);
  const refusal = explainWhyFolderIsRefused(path, held?.place, held?.record);
  if (refusal === undefined) return undefined;
  return {
    name: NAME_OF_FINDING,
    where: path,
    status: "wrong",
    seen: `The workspace of the stream ${stream} is no longer the real folder that boros made: no command that opens it will start.`,
    said: keepVisibleLines([...sayWhereItLeadsNow(path), refusal.why]),
    advice: `This concerns the stream ${stream} and no other: ${refusal.whatToDoWithoutPaths}.`,
  };
}

function sayHowManyAreNew(count: number, newToBoros: number): string {
  return `Of ${countWithNoun(count, "folder")} looked at, ${newToBoros} ${newToBoros === 1 ? "has" : "have"} no place on record yet: at its first start boros takes the folder that ${newToBoros === 1 ? "it" : "each"} leads to.`;
}

function tellWhatIsNoFault({ count, newToBoros, faults }: FoldersLookedAt): Finding[] {
  const areAllRight = faults.length === 0;
  if (!areAllRight && newToBoros.length === 0) return [];
  const allRight = `${count === 1 ? "1 folder was looked at, and it leads" : `${count} folders were looked at, and each leads`} where it should.`;
  const seen = [
    ...(areAllRight ? [allRight] : []),
    ...(newToBoros.length === 0 ? [] : [sayHowManyAreNew(count, newToBoros.length)]),
  ].join(" ");
  const taken = newToBoros.map(({ path, place }) =>
    place === path ? path : `${path}, which leads to ${place}`,
  );
  return [
    {
      name: NAME_OF_FINDING,
      status: "ok",
      seen,
      ...(taken.length === 0 ? {} : { said: keepVisibleLines(taken) }),
    },
  ];
}

function tellNothingToLookAt(isPolicyRead: boolean): Finding {
  const seen = isPolicyRead
    ? "The policy opens no folder to write, and no stream has a workspace here."
    : "No stream has a workspace here.";
  return { name: NAME_OF_FINDING, status: "absent", seen };
}

function leaveOutPastMost(findings: readonly Finding[]): Finding[] {
  if (findings.length <= MAX_FINDINGS_OF_A_PART) return [...findings];
  const shown = findings.slice(0, MAX_FINDINGS_OF_A_PART - 1);
  const leftOut = findings.slice(shown.length);
  return [
    ...shown,
    {
      name: NAME_OF_FINDING,
      status: leftOut.some(({ status }) => status === "wrong") ? "wrong" : "warn",
      seen: `${leftOut.length} more findings about the folders opened to write are left out here.`,
      advice: LEFT_OUT_ADVICE,
    },
  ];
}

export class OpenedFoldersCheckup implements Examinable {
  readonly about = NAME_OF_FINDING;
  private readonly dataDir: string;
  private readonly machine: Machine;

  constructor(dataDir: string, machine: Machine) {
    this.dataDir = dataDir;
    this.machine = machine;
  }

  async examine({ projects, isolation }: Installed): Promise<Finding[]> {
    const { dataDir, machine } = this;
    const repositories = projects.map(({ repository }) => repository);
    const onRecord = lookAtPlacesOnRecord(isolation, { dataDir, machine, repositories });
    const opened = isolation ? listPathsOpened(isolation, onRecord, { dataDir, home: machine.home }) : [];
    const workspaces = resolve(dataDir, WORKSPACES_FOLDER);
    const streams = listStreamsWithWorkspace(workspaces);

    const told = opened.map((each) => ({
      each,
      fault: tellPathRefused(each) ?? tellPathThatIsLink(each),
    }));
    const faults = [
      ...onRecord.recordsNotRead.map(tellRecordNotRead),
      ...told.flatMap(({ fault }) => fault ?? []),
      ...streams.flatMap(
        (stream) => tellWorkspaceRefused(resolve(workspaces, stream), stream, onRecord) ?? [],
      ),
    ];
    const count = opened.length + streams.length;
    if (count === 0 && faults.length === 0) return [tellNothingToLookAt(isolation !== undefined)];
    const newToBoros = told.flatMap(({ each, fault }) =>
      fault === undefined && each.record === undefined ? [each] : [],
    );
    return leaveOutPastMost([
      ...faults.filter(({ status }) => status === "wrong"),
      ...faults.filter(({ status }) => status === "warn"),
      ...tellWhatIsNoFault({ count, newToBoros, faults }),
    ]);
  }
}
