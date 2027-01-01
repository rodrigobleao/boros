import { INDEX_VARIABLE, indexBesideExport } from "../reading/export.ts";
import { type Bound, gitOutput, inside, outputInside } from "../shared/git.ts";
import { CLASH_STATUS, type SidesOfMerge } from "./rebase.ts";

const ENTRY_END = "\0";
const END_OF_VERSIONS = `${ENTRY_END}${ENTRY_END}`;
const PATH_START = "\t";
export const STAGE_OF_BASE = "1";
export const STAGE_OF_TRUNK = "2";
export const STAGE_OF_STREAM = "3";

// why: git writes these names beside the marks, and with the name of a commit there a step would change the marks that an earlier one left; held by "leaves a later step with what it changed alone, and the marks of an earlier one as they were"
const NAME_OF_TRUNK_SIDE = "refs/worktree/trunk";
const NAME_OF_STREAM_SIDE = "refs/worktree/stream";

export type Version = { readonly mode: string; readonly object: string };

export type VersionsByStage = ReadonlyMap<string, Version>;

export type PlaceOfChange = { readonly base: string; readonly held: string };

type MergeListed = {
  readonly tree: string;
  readonly clashing: ReadonlyMap<string, VersionsByStage>;
  readonly messages: readonly string[];
};

export type MergeWithMarks = { readonly tree: string; readonly clashing: readonly string[] };

function groupVersionsByPath(entries: readonly string[]): Map<string, VersionsByStage> {
  const files = new Map<string, VersionsByStage>();
  for (const entry of entries) {
    const [mode = "", object = "", stage = ""] = entry.slice(0, entry.indexOf(PATH_START)).split(" ");
    const path = entry.slice(entry.indexOf(PATH_START) + 1);
    files.set(path, new Map([...(files.get(path) ?? []), [stage, { mode, object }]]));
  }
  return files;
}

export async function mergeListingVersions(
  merging: Bound,
  { ours, theirs }: SidesOfMerge,
  failed: string,
  settings: readonly string[] = [],
): Promise<MergeListed> {
  const merged = await inside(merging, [...settings, "merge-tree", "-z", ours, theirs]);
  if (!merged.ok && merged.status !== CLASH_STATUS) {
    throw new Error(`${failed}. Git said: ${merged.output}`);
  }
  const [versions = "", messages = ""] = merged.output.split(END_OF_VERSIONS);
  const [tree = "", ...entries] = versions.split(ENTRY_END).filter((entry) => entry !== "");
  return { tree, clashing: groupVersionsByPath(entries), messages: messages.split(ENTRY_END) };
}

export async function writeTreeTakingVersions(
  merging: Bound,
  tree: string,
  taken: ReadonlyMap<string, Version | undefined>,
): Promise<string> {
  const own = { [INDEX_VARIABLE]: indexBesideExport(merging.workTree) };
  const inOwnIndex = (args: readonly string[]) => gitOutput(merging.workTree, args, merging, own);
  await inOwnIndex(["read-tree", tree]);
  for (const [path, version] of taken) {
    const entry = version
      ? ["--cacheinfo", `${version.mode},${version.object},${path}`]
      : ["--force-remove", "--", path];
    await inOwnIndex(["update-index", ...entry]);
  }
  return inOwnIndex(["write-tree"]);
}

async function chooseVersionsWithoutMarks(
  merging: Bound,
  { tree, clashing }: MergeListed,
  generated: readonly string[],
): Promise<ReadonlyMap<string, Version | undefined>> {
  const chosen = new Map<string, Version | undefined>();
  for (const [path, versions] of clashing) {
    const trunk = versions.get(STAGE_OF_TRUNK);
    const stream = versions.get(STAGE_OF_STREAM);
    if (generated.includes(path)) {
      chosen.set(path, trunk);
    } else if (trunk && stream) {
      const written = await inside(merging, ["rev-parse", `${tree}:${path}`]);
      // why: git puts no marks in a file that is not text and leaves the version of the trunk alone, so what the stream wrote would be in no file; held by "keeps what the stream wrote in a file that is not text, where git can put no marks"
      if (written.output === trunk.object) chosen.set(path, stream);
    }
  }
  return chosen;
}

export async function mergeLeavingMarks(
  merging: Bound,
  { base, held }: PlaceOfChange,
  work: string,
  generated: readonly string[],
): Promise<MergeWithMarks> {
  const made = ["commit-tree", held, "-p", base, "-m", work];
  await outputInside(merging, ["update-ref", NAME_OF_TRUNK_SIDE, await outputInside(merging, made)]);
  await outputInside(merging, ["update-ref", NAME_OF_STREAM_SIDE, work]);
  const sides = { ours: NAME_OF_TRUNK_SIDE, theirs: NAME_OF_STREAM_SIDE };
  const merged = await mergeListingVersions(
    merging,
    sides,
    `The commit ${work} could not be put on the trunk`,
  );
  const chosen = await chooseVersionsWithoutMarks(merging, merged, generated);
  const tree = await writeTreeTakingVersions(merging, merged.tree, chosen);
  return { tree, clashing: [...merged.clashing.keys()] };
}
