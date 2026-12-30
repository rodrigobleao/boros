import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { LineRefusedBefore } from "@boros/kernel";
import type { Mutant } from "../mutants/mutant.ts";
import { mutantsOf } from "../mutants/mutants.ts";
import { Reader, type Source } from "../mutants/source.ts";
import type { Target } from "../runs/outcome.ts";
import type { Settings } from "../shared/settings.ts";
import { isTried } from "./offer.ts";
import { BETWEEN_WRONGS_OF_LINE, describeInEveryWay } from "./refused-lines.ts";

function readDescriptionsInWords(words: string, known: readonly string[]): string[] {
  return known.flatMap((description) => {
    if (words === description) return [description];
    const start = `${description}${BETWEEN_WRONGS_OF_LINE}`;
    const rest = words.startsWith(start) ? readDescriptionsInWords(words.slice(start.length), known) : [];
    return rest.length === 0 ? [] : [description, ...rest];
  });
}

export function pickWrongChangesNamedInWords(words: string, offered: readonly Mutant[]): Mutant[] {
  const known = [...new Set(offered.flatMap(describeInEveryWay))];
  const said = readDescriptionsInWords(words, known);
  return offered.filter((mutant) => describeInEveryWay(mutant).some((way) => said.includes(way)));
}

function pickWrongChangesOfLine({ path, line, wrong }: LineRefusedBefore, source: Source): Mutant[] {
  const lines = source.lineStarts.length;
  if (line > lines) throw new Error(`${path}:${line} is not in the code: that file ends at line ${lines}.`);
  const picked = pickWrongChangesNamedInWords(wrong, mutantsOf(path, source, new Set([line])));
  if (picked.length > 0) return picked;
  throw new Error(
    `What the refusal says of ${path}:${line} holds a part that is no wrong change of that line as it is now: ${wrong}`,
  );
}

export function findWrongChangesNamedAgain(
  root: string,
  files: readonly string[],
  refusedLines: readonly LineRefusedBefore[],
  settings: Settings,
): Target[] {
  const reader = new Reader();
  try {
    return [...Map.groupBy(refusedLines, ({ path }) => path)].map(([file, linesOfFile]) => {
      if (!files.includes(file) || !isTried(file, settings))
        throw new Error(
          `${file} is not in the code that this tool tries, and the refusal names a line of it.`,
        );
      const text = readFileSync(join(root, file), "utf8");
      const source = reader.read(text);
      const picked = linesOfFile.flatMap((refused) => pickWrongChangesOfLine(refused, source));
      const mutantOfEachChange = new Map(picked.map((mutant) => [JSON.stringify(mutant), mutant]));
      return { file, text, mutants: [...mutantOfEachChange.values()] };
    });
  } finally {
    reader.close();
  }
}
