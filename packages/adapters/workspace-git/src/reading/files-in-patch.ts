import { isUtf8 } from "node:buffer";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { gitOutput } from "../shared/git.ts";
import { PATCH_OF_EVERY_CHANGE } from "./patch.ts";

const FILE_CHANGED =
  /:(?<modeBefore>\d+) (?<mode>\d+) \w+ \w+ (?:R\d+\0(?<pathBefore>[^\0]*)|(?<status>[A-Z]))\0(?<path>[^\0]*)\0/gy;
const START_OF_FILE = "\ndiff ";
const SECTIONS_OF_CHANGED_TYPE = 2;
export const START_OF_HUNK = "\n@@ -";

export const ADDED = "A";
const TYPE_CHANGED = "T";
export const MODE_OF_PLAIN_FILE = "100644";

const EntryOfFileSchema = z.object({
  modeBefore: z.string(),
  mode: z.string(),
  status: z.string().optional(),
  pathBefore: z.string().optional(),
  path: z.string(),
});

export type EntryOfFile = z.infer<typeof EntryOfFileSchema>;

export type FileInPatch = Readonly<{ entry: EntryOfFile; patches: readonly string[] }>;

type PatchToWrite = Readonly<{ from: string; to: string; into: string; asked?: readonly string[] }>;

export function decodeBytes(bytes: string): string {
  return Buffer.from(bytes, "latin1").toString("utf8");
}

export function isPlainText(bytes: string): boolean {
  return !bytes.includes("\0") && isUtf8(Buffer.from(bytes, "latin1"));
}

function splitPatchByFile(printed: string): FileInPatch[] {
  const entries = [...printed.matchAll(FILE_CHANGED)];
  const lengthOfEntries = entries.map(([entry]) => entry).join("").length;
  const patchWithoutSeparator = printed.slice(lengthOfEntries + 1);
  const [, ...patches] = `\n${patchWithoutSeparator}`.split(START_OF_FILE);
  return entries.map(({ groups }) => {
    const entry = EntryOfFileSchema.parse(groups);
    const count = entry.status === TYPE_CHANGED ? SECTIONS_OF_CHANGED_TYPE : 1;
    return { entry, patches: patches.splice(0, count) };
  });
}

export async function readFilesInPatch(
  repository: string,
  { from, to, into, asked = [] }: PatchToWrite,
): Promise<FileInPatch[]> {
  const printed = [...asked, "--raw", "-z", "--patch", `--output=${into}`];
  await gitOutput(repository, ["diff", ...PATCH_OF_EVERY_CHANGE, ...printed, from, to]);
  return splitPatchByFile(await readFile(into, "latin1"));
}
