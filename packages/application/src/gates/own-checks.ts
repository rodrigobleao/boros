import type { CommitId, FileOfAddedLine, KeyFinding, StreamId } from "@boros/kernel";
import { findKeysInAddedLines, GateNameSchema, LINE_TOO_LONG_TO_CHECK } from "@boros/kernel";
import type { Application } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { GateRefusal } from "./remote-checks.ts";

const KEYS_GATE = GateNameSchema.parse("keys");

const KEYS_REFUSAL_HEADING =
  "These lines that the change adds hold what looks like a key, or are too long to be checked for one:";

const FILE_WITH_UNREADABLE_NAME = "a file whose name git could not write";

const KEY_ADVICE =
  "Take each key out of the work: a key never goes into a repository. Read it from the environment when the program runs, and say in your report that a key was in your work, so that whoever owns it can replace it. A value that is made up and only looks like a key says so: it holds a word such as example, fake or placeholder.";

const LINE_TOO_LONG_ADVICE =
  "A line that long is not read for keys, so it is not let through: break it into shorter lines, or leave that file out of the work.";

function nameFileOfFoundKey(file: FileOfAddedLine): string {
  switch (file.kind) {
    case "named":
      return file.path;
    case "unreadable":
      return FILE_WITH_UNREADABLE_NAME;
  }
}

function refusalOfFoundKeys(findings: readonly KeyFinding[]): GateRefusal {
  const lines = findings.map(({ file, line, kind }) => `${nameFileOfFoundKey(file)}, line ${line}: ${kind}`);
  const hasKey = findings.some((finding) => finding.kind !== LINE_TOO_LONG_TO_CHECK);
  const hasTooLong = findings.some((finding) => finding.kind === LINE_TOO_LONG_TO_CHECK);
  const advice = [...(hasKey ? [KEY_ADVICE] : []), ...(hasTooLong ? [LINE_TOO_LONG_ADVICE] : [])];
  const detail = [KEYS_REFUSAL_HEADING, ...lines, ...advice].join("\n");
  return { kind: "failed", gate: KEYS_GATE, detail, certain: true };
}

export async function refusalByOwnChecks(
  app: Application,
  project: ProjectConfig,
  stream: StreamId,
  candidate: CommitId,
): Promise<GateRefusal | undefined> {
  const findings = findKeysInAddedLines(await app.workspaces.added(project, stream, candidate));
  return findings.length > 0 ? refusalOfFoundKeys(findings) : undefined;
}
