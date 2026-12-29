import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { isJudgedResult, isNoticedResult } from "../runs/outcome.ts";
import { type OutcomesFile, OutcomesFileSchema } from "../runs/outcomes-file.ts";

const OUTCOMES_FILE_PATTERN = "**/*.json";

const USAGE = "Usage: node tools/mutation/src/shards/tally.ts <folder>...";

export type TallyRow = { readonly file: string; readonly tried: number; readonly notNoticed: number };

export type Tally =
  | { readonly kind: "counted"; readonly filesRead: number; readonly rows: readonly TallyRow[] }
  | { readonly kind: "uncounted"; readonly reason: string };

type ReadOutcomes =
  | { readonly kind: "read"; readonly outcomes: OutcomesFile }
  | { readonly kind: "unparsed"; readonly cause: string };

function readOutcomesFile(path: string): ReadOutcomes {
  try {
    return { kind: "read", outcomes: OutcomesFileSchema.parse(JSON.parse(readFileSync(path).toString())) };
  } catch (error) {
    return { kind: "unparsed", cause: error instanceof z.ZodError ? z.prettifyError(error) : String(error) };
  }
}

function sumOutcomesOfEachFile(outcomes: OutcomesFile): TallyRow[] {
  return [...Map.groupBy(outcomes, ({ file }) => file)]
    .map(([file, ofFile]) => {
      const judged = ofFile.filter(({ result }) => isJudgedResult(result));
      const notNoticed = judged.filter(({ result }) => !isNoticedResult(result)).length;
      return { file, tried: judged.length, notNoticed };
    })
    .sort((one, other) => other.notNoticed - one.notNoticed || one.file.localeCompare(other.file));
}

export function tallyOutcomesUnderFolders(folders: readonly string[]): Tally {
  if (folders.length === 0) return { kind: "uncounted", reason: `No folder was named. ${USAGE}` };
  const outcomes: OutcomesFile = [];
  let filesRead = 0;
  for (const folder of folders) {
    const names = globSync(OUTCOMES_FILE_PATTERN, { cwd: folder });
    if (names.length === 0) {
      const reason = `The folder ${folder} holds no outcomes file (${OUTCOMES_FILE_PATTERN}), so nothing is tallied.`;
      return { kind: "uncounted", reason };
    }
    for (const name of names) {
      const path = join(folder, name);
      const read = readOutcomesFile(path);
      switch (read.kind) {
        case "unparsed": {
          const reason = `The file ${path} does not parse as a list of outcomes, so nothing is tallied: ${read.cause}`;
          return { kind: "uncounted", reason };
        }
        case "read":
          for (const outcome of read.outcomes) outcomes.push(outcome);
          filesRead += 1;
      }
    }
  }
  return { kind: "counted", filesRead, rows: sumOutcomesOfEachFile(outcomes) };
}
