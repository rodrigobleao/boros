import type { MarkLeft } from "../ports.ts";
import { type Files, said } from "./memory-repository.ts";

const LINE_THAT_GIT_WRITES_AROUND_A_CLASH = /^(<{7}|>{7}) /;

export function listMarksInClashingFiles(held: Files, clashing: readonly string[]): MarkLeft[] {
  return clashing.flatMap((path) => {
    const lines = said(held, path).split("\n");
    return lines.flatMap((text, index) =>
      LINE_THAT_GIT_WRITES_AROUND_A_CLASH.test(text) ? [{ path, line: index + 1, text }] : [],
    );
  });
}
