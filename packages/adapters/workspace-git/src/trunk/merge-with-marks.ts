import { INDEX_VARIABLE, indexBesideExport } from "../reading/export.ts";
import { type Bound, gitOutput, inside, outputInside } from "../shared/git.ts";
import { CLASH_STATUS } from "./rebase.ts";

const ENTRY_END = "\0";
const PATH_START = "\t";
const STAGE_OF_TRUNK = "2";
const STAGE_OF_STREAM = "3";

// why: git writes these names beside the marks, and with the name of a commit there a step would change the marks that an earlier one left; held by "leaves a later step with what it changed alone, and the marks of an earlier one as they were"
const NAME_OF_TRUNK_SIDE = "refs/worktree/trunk";
const NAME_OF_STREAM_SIDE = "refs/worktree/stream";

type Version = { readonly mode: string; readonly object: string };

type VersionsByStage = ReadonlyMap<string, Version>;

export type PlaceOfChange = { readonly base: string; readonly held: string };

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

async function chooseVersionsWithoutMarks(
  merging: Bound,
  tree: string,
  clashing: ReadonlyMap<string, VersionsByStage>,
  generated: readonly string[],
): Promise<string> {
  const own = { [INDEX_VARIABLE]: indexBesideExport(merging.workTree) };
  const inOwnIndex = (args: readonly string[]) => gitOutput(merging.workTree, args, merging, own);
  const takeVersion = ({ mode, object }: Version, path: string) =>
    inOwnIndex(["update-index", "--cacheinfo", `${mode},${object},${path}`]);
  await inOwnIndex(["read-tree", tree]);
  for (const [path, versions] of clashing) {
    const trunk = versions.get(STAGE_OF_TRUNK);
    const stream = versions.get(STAGE_OF_STREAM);
    if (generated.includes(path)) {
      await (trunk ? takeVersion(trunk, path) : inOwnIndex(["update-index", "--force-remove", "--", path]));
    } else if (trunk && stream) {
      const written = await inside(merging, ["rev-parse", `${tree}:${path}`]);
      // why: git puts no marks in a file that is not text and leaves the version of the trunk alone, so what the stream wrote would be in no file; held by "keeps what the stream wrote in a file that is not text, where git can put no marks"
      if (written.output === trunk.object) await takeVersion(stream, path);
    }
  }
  return inOwnIndex(["write-tree"]);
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
  const asked = ["merge-tree", "-z", "--no-messages", NAME_OF_TRUNK_SIDE, NAME_OF_STREAM_SIDE];
  const merged = await inside(merging, asked);
  if (!merged.ok && merged.status !== CLASH_STATUS) {
    throw new Error(`The commit ${work} could not be put on the trunk. Git said: ${merged.output}`);
  }
  const [tree = "", ...entries] = merged.output.split(ENTRY_END).filter((entry) => entry !== "");
  const clashing = groupVersionsByPath(entries);
  const settled = await chooseVersionsWithoutMarks(merging, tree, clashing, generated);
  return { tree: settled, clashing: [...clashing.keys()] };
}
