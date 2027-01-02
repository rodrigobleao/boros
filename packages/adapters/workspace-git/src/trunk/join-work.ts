import { isUtf8 } from "node:buffer";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { joinChangesOfBothSides } from "@boros/application";
import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { type Bound, inside, outputInside } from "../shared/git.ts";
import {
  isWhatGitWrote,
  type PartOfFile,
  readHunksOfSide,
  splitFileWhereSidesTouch,
  splitIntoLinesWithEnds,
  type VersionsOfPlace,
} from "./clash-places.ts";
import {
  mergeListingVersions,
  STAGE_OF_BASE,
  STAGE_OF_STREAM,
  STAGE_OF_TRUNK,
  type Version,
  type VersionsByStage,
  writeTreeTakingVersions,
} from "./merge-with-marks.ts";
import { madeAgain, mergeByAttributesOfCommit, type SidesOfMerge } from "./rebase.ts";

const SHOWING_BASE = ["-c", "merge.conflictStyle=diff3"];

// why: a merge compares lines this way, and by another the places would not be those where git stopped; held by "is found among lines that repeat, where another way to compare them finds other places"
const LIKE_A_MERGE = ["--histogram", "--no-indent-heuristic"];
const COMPARED_AS_A_MERGE_DOES = ["diff", "--no-ext-diff", "--text", "--unified=0", ...LIKE_A_MERGE];

const KIND_OF_ANY_CLASH = "CONFLICT";
const KIND_OF_CLASHING_LINES = "CONFLICT (contents)";

export type PlaceJoined = Readonly<{
  path: string;
  line: number;
  base: string;
  trunk: string;
  stream: string;
  result: string;
}>;

type NothingJoined = Readonly<{ kind: "nothing_joined" }>;

export type WorkJoined =
  | Readonly<{ kind: "joined"; head: CommitId; files: readonly string[]; places: readonly PlaceJoined[] }>
  | NothingJoined;

const NOTHING_JOINED: NothingJoined = { kind: "nothing_joined" };

type MergeJoined = Readonly<{ kind: "merged"; tree: string; places: readonly PlaceJoined[] }>;

type TextJoined = Readonly<{ text: string; places: readonly PlaceJoined[] }>;

type ObjectsOfFile = Readonly<{ mode: string; base: string; trunk: string; stream: string }>;

type FileThatClashed = Readonly<{ path: string; objects: ObjectsOfFile; tree: string; base: string }>;

function listKindsOfMessages(messages: readonly string[]): string[] {
  const kinds: string[] = [];
  let rest = messages;
  while (rest.length > 0) {
    const [countOfPaths, ...pathsAndKind] = rest;
    const [kind = "", , ...next] = pathsAndKind.slice(Number(countOfPaths));
    kinds.push(kind);
    rest = next;
  }
  return kinds;
}

export async function readBytesOfObject(merging: Bound, object: string): Promise<Buffer> {
  const name = await outputInside(merging, ["unpack-file", object]);
  return readFile(join(merging.workTree, name));
}

function isTextOfUtf8(bytes: Buffer): boolean {
  return isUtf8(bytes) && !bytes.includes(0);
}

function writePlaceAsTexts(place: VersionsOfPlace, result: readonly string[]) {
  const { base, trunk, stream } = place;
  return { base: base.join(""), trunk: trunk.join(""), stream: stream.join(""), result: result.join("") };
}

function joinPlacesOfFile(path: string, parts: readonly PartOfFile[]): TextJoined | undefined {
  const places: PlaceJoined[] = [];
  let lines: readonly string[] = [];
  for (const part of parts) {
    if (part.kind === "stopped") {
      const joined = joinChangesOfBothSides(part.place);
      if (joined.kind !== "joined") return undefined;
      places.push({ path, line: lines.length + 1, ...writePlaceAsTexts(part.place, joined.lines) });
      lines = [...lines, ...joined.lines];
    } else {
      lines = [...lines, ...part.lines];
    }
  }
  return { text: lines.join(""), places };
}

async function joinTextOfFile(
  merging: Bound,
  { path, tree, objects }: FileThatClashed,
): Promise<TextJoined | undefined> {
  const base = await readBytesOfObject(merging, objects.base);
  const trunk = await readBytesOfObject(merging, objects.trunk);
  const stream = await readBytesOfObject(merging, objects.stream);
  if (![base, trunk, stream].every(isTextOfUtf8)) return undefined;
  const listHunks = async (object: string, side: Buffer) => {
    const compared = [...COMPARED_AS_A_MERGE_DOES, objects.base, object];
    return readHunksOfSide(await outputInside(merging, compared), splitIntoLinesWithEnds(side.toString()));
  };
  const parts = splitFileWhereSidesTouch({
    base: splitIntoLinesWithEnds(base.toString()),
    trunk: await listHunks(objects.trunk, trunk),
    stream: await listHunks(objects.stream, stream),
  });
  const written = await readBytesOfObject(merging, `${tree}:${path}`);
  // why: git never looks at the lines of a link and keeps the one of the trunk, though the lines of its versions could be joined; held by "is one where the other file is a link that each side pointed elsewhere"
  return isWhatGitWrote(parts, splitIntoLinesWithEnds(written.toString()))
    ? joinPlacesOfFile(path, parts)
    : undefined;
}

function findObjectsOfOneMode(versions: VersionsByStage): ObjectsOfFile | undefined {
  const base = versions.get(STAGE_OF_BASE);
  const trunk = versions.get(STAGE_OF_TRUNK);
  const stream = versions.get(STAGE_OF_STREAM);
  if (!base || !trunk || !stream) return undefined;
  if (base.mode !== trunk.mode || base.mode !== stream.mode) return undefined;
  return { mode: base.mode, base: base.object, trunk: trunk.object, stream: stream.object };
}

async function joinFile(
  merging: Bound,
  file: FileThatClashed,
): Promise<Readonly<{ version: Version; places: readonly PlaceJoined[] }> | undefined> {
  // why: git gives a file that a side moved its new name in every version, and only the commit under both sides tells that it had another; held by "is one where a side moved the other file, whichever side it was"
  const before = await inside(merging, ["rev-parse", `${file.base}:${file.path}`]);
  if (before.output !== file.objects.base) return undefined;
  const joined = await joinTextOfFile(merging, file);
  if (!joined) return undefined;
  const besideExport = `${merging.workTree}.joined`;
  await writeFile(besideExport, joined.text);
  const object = await outputInside(merging, ["hash-object", "-w", "--no-filters", besideExport]);
  return { version: { mode: file.objects.mode, object }, places: joined.places };
}

async function mergeJoiningClashes(
  merging: Bound,
  sides: SidesOfMerge,
  failed: string,
  generated: readonly string[],
): Promise<MergeJoined | NothingJoined> {
  const { tree, clashing, messages } = await mergeListingVersions(merging, sides, failed, SHOWING_BASE);
  const files = [...clashing].map(([path, versions]) => ({ path, objects: findObjectsOfOneMode(versions) }));
  const isOtherClash = (kind: string) =>
    kind.startsWith(KIND_OF_ANY_CLASH) && kind !== KIND_OF_CLASHING_LINES;
  if (listKindsOfMessages(messages).some(isOtherClash)) return NOTHING_JOINED;
  if (generated.some((path) => clashing.has(path))) return NOTHING_JOINED;
  const base = await outputInside(merging, ["merge-base", sides.ours, sides.theirs]);
  const taken = new Map<string, Version>();
  const places: PlaceJoined[] = [];
  for (const { path, objects } of files) {
    const joined = objects && (await joinFile(merging, { path, objects, tree, base }));
    if (!joined) return NOTHING_JOINED;
    taken.set(path, joined.version);
    places.push(...joined.places);
  }
  return { kind: "merged", tree: await writeTreeTakingVersions(merging, tree, taken), places };
}

export function joinWorkWithTrunk(
  checkout: Bound,
  generated: readonly string[],
  { work, trunk }: Readonly<{ work: CommitId; trunk: CommitId }>,
): Promise<WorkJoined> {
  // why: a rebase merges by the attributes in the folder, which are those of the last commit of the stream; held by "are those of the stream, as in a rebase"
  return mergeByAttributesOfCommit(checkout, work, async (merging) => {
    const failed = `The work at ${work} could not be joined with the trunk at ${trunk}`;
    const whole = await mergeJoiningClashes(merging, { ours: trunk, theirs: work }, failed, generated);
    if (whole.kind !== "merged") return whole;
    const files = [...new Set(whole.places.map(({ path }) => path))];
    const made = await madeAgain<NothingJoined>(merging, work, trunk, (bound, sides, failedCommit) =>
      mergeJoiningClashes(bound, sides, failedCommit, generated),
    );
    if (made.kind !== "made") return made;
    // why: joined one by one, the commits may end with other files than the whole work, and those files are what the review reads; held by "is joined in no file when its commits, joined one by one, end with other files than the whole work"
    const filesOfCommits = await outputInside(merging, ["rev-parse", `${made.head}^{tree}`]);
    if (filesOfCommits !== whole.tree) return NOTHING_JOINED;
    return { kind: "joined", head: CommitIdSchema.parse(made.head), files, places: whole.places };
  });
}
