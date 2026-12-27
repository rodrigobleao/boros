import type { CommitId, StreamId } from "@boros/kernel";
import type { ProjectConfig } from "./project.ts";

export type NamedLine = Readonly<{ path: string; line: number }>;

export type AskStepsThatWroteLines = (
  project: ProjectConfig,
  stream: StreamId,
  judged: CommitId,
  lines: readonly NamedLine[],
) => Promise<number[]>;

const PATH_THEN_LINE_NUMBER = /(?<![^\s"'`:,;])([^\s"'`:,;]+):([1-9]\d*)(?!\w)/g;

const PRINTED_BEFORE_PATH = /^(?:[([{<]|\.\/)+/;

export function readLinesNamedInRefusal(printed: string): NamedLine[] {
  const named = new Map<string, NamedLine>();
  for (const [, path = "", number] of printed.matchAll(PATH_THEN_LINE_NUMBER)) {
    const line = Number(number);
    for (const each of [path, path.replace(PRINTED_BEFORE_PATH, "")]) {
      if (each !== "") named.set(`${each}:${line}`, { path: each, line });
    }
  }
  return [...named.values()];
}
