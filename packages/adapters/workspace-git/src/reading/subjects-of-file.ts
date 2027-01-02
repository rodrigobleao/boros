import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { SubjectOfCommit } from "@boros/application";
import type { CommitId } from "@boros/kernel";
import { type Bound, outputInside } from "../shared/git.ts";
import { decodeBytes, isPlainText } from "./files-in-patch.ts";

const SUBJECTS_FILE = "subjects";
const SUBJECTS_ENDED_BY_ZERO_BYTE = ["-z", "--format=%s"];

// why: left to itself git follows one side alone of a merge that holds the file as that side does, and told to follow both it names merges that only brought the change of one; held by "are those of the commits behind each merge, and of a merge only when both its sides changed the file"
const EVERY_COMMIT_THAT_CHANGED_IT = "--simplify-merges";

function readSubject(bytes: string): SubjectOfCommit {
  return isPlainText(bytes) ? { kind: "text", text: decodeBytes(bytes) } : { kind: "unreadable" };
}

export async function listSubjectsOfFileNewestFirst(
  reading: Bound,
  { since, upTo }: Readonly<{ since: string; upTo: CommitId }>,
  path: string,
): Promise<SubjectOfCommit[]> {
  const into = join(reading.workTree, SUBJECTS_FILE);
  const printed = [EVERY_COMMIT_THAT_CHANGED_IT, ...SUBJECTS_ENDED_BY_ZERO_BYTE, `--output=${into}`];
  await outputInside(reading, ["log", ...printed, `${since}..${upTo}`, "--", `:(literal)${path}`]);
  const subjects = await readFile(into, "latin1");
  return subjects.split("\0").slice(0, -1).map(readSubject);
}
