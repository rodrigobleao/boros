import type { CommitId, NamedLine, StreamId } from "@boros/kernel";
import type { ProjectConfig } from "../project/project.ts";

export type AskStepsThatWroteLines = (
  project: ProjectConfig,
  stream: StreamId,
  judged: CommitId,
  lines: readonly NamedLine[],
) => Promise<number[]>;
