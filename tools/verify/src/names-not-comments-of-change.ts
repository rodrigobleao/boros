import { changedLines } from "@boros/mutation/shared/patch.ts";
import type { Finding } from "./finding.ts";
import { commentFindings } from "./names/comments.ts";
import { functionNameFindings, functionNameTakenFindings } from "./names/function-names.ts";
import { functionSizeFindingsOnLines, type LinesOfEachPath } from "./names/function-size-of-change.ts";
import { isPathUnderSweptPrefix } from "./names/swept.ts";
import { whyLineFindings } from "./names/why-lines.ts";
import type { ReadingOfRepository } from "./names-not-comments.ts";
import type { ParsedSourceFile } from "./typescript-parser.ts";

export const SENTENCE_OF_A_LINE_THE_CHANGE_TOUCHES =
  "The rule holds for this line because the change under review adds or changes it, though its package is not swept yet.";

function linesTouchedOutsideCodeHeldWhole(
  reading: ReadingOfRepository,
  prefixesHeldWhole: readonly string[],
  patchOfChange: string,
): LinesOfEachPath {
  return new Map(
    [...changedLines(patchOfChange)].filter(
      ([path]) => reading.sourcePaths.includes(path) && !isPathUnderSweptPrefix(path, prefixesHeldWhole),
    ),
  );
}

function placesOfLines(linesTouched: LinesOfEachPath): Set<string> {
  return new Set([...linesTouched].flatMap(([path, lines]) => [...lines].map((line) => `${path}:${line}`)));
}

function findingsOfDeclarationsAndReasons(
  reading: ReadingOfRepository,
  touchedFiles: readonly ParsedSourceFile[],
): Finding[] {
  return [
    ...touchedFiles.flatMap((file) =>
      whyLineFindings(file, reading.readTitlesOfTests, reading.readAnchorsOfMeasurements),
    ),
    ...touchedFiles.flatMap(functionNameFindings),
    ...functionNameTakenFindings(reading.sourcePaths.map(reading.parseFileOfRepository)),
  ];
}

function markLineTheChangeTouches(finding: Finding): Finding {
  return { ...finding, problem: `${finding.problem} ${SENTENCE_OF_A_LINE_THE_CHANGE_TOUCHES}` };
}

export function findingsOfLinesTheChangeTouches(
  reading: ReadingOfRepository,
  prefixesHeldWhole: readonly string[],
  patchOfChange: string | undefined,
): Finding[] {
  if (patchOfChange === undefined) return [];
  const linesTouched = linesTouchedOutsideCodeHeldWhole(reading, prefixesHeldWhole, patchOfChange);
  if (linesTouched.size === 0) return [];
  const touched = [...linesTouched].map(([path, lines]) => ({
    file: reading.parseFileOfRepository(path),
    lines,
  }));
  const touchedFiles = touched.map(({ file }) => file);
  const placesTouched = placesOfLines(linesTouched);
  return [
    ...touched.flatMap(({ file, lines }) => commentFindings(file, lines)),
    ...findingsOfDeclarationsAndReasons(reading, touchedFiles).filter((finding) =>
      placesTouched.has(finding.where),
    ),
    ...functionSizeFindingsOnLines(reading.root, linesTouched),
  ].map(markLineTheChangeTouches);
}
