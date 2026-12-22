import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NOT_TRIED, TRIED } from "./constants.ts";
import { unobservableIn } from "./marks.ts";
import { mutantsOf, spread } from "./mutants.ts";
import type { ChangedLines } from "./patch.ts";
import type { Target } from "./round.ts";
import { Reader } from "./source.ts";
import type { Excused } from "./verdict.ts";

/** Whether a file holds code that is tried: a source of a package or of a tool, and no test or help of one. */
export function isTried(file: string): boolean {
  return TRIED.test(file) && !NOT_TRIED.some((pattern) => pattern.test(file));
}

/** What a change offers: the wrong changes to try in each file, and the lines that say none can be seen. */
export type Offered = {
  readonly targets: readonly Target[];
  readonly excused: readonly Excused[];
  /** How many lines offer a wrong change, the excused ones among them. */
  readonly lines: number;
};

/** What one file of the change offers. A line that says no test can see it go wrong is not tried, and is named. */
function offeredBy(reader: Reader, root: string, file: string, lines: ReadonlySet<number>): Offered {
  const text = readFileSync(join(root, file), "utf8");
  const all = mutantsOf(file, reader.read(text), lines);
  const offering = new Set(all.map((mutant) => mutant.line));
  const excused = unobservableIn(text)
    .filter(({ line }) => offering.has(line))
    .map(({ line, reason }) => ({ file, line, reason }));
  const silent = new Set(excused.map(({ line }) => line));
  const mutants = all.filter((mutant) => !silent.has(mutant.line));
  return { targets: mutants.length === 0 ? [] : [{ file, text, mutants }], excused, lines: offering.size };
}

/**
 * What a change offers, over all its files that hold code to try and are still there, in the order
 * of their names. `root` is the folder of the repository, and the lines are named from there.
 */
export function offeredIn(root: string, lines: ChangedLines): Offered {
  const reader = new Reader();
  try {
    const each = [...lines]
      .filter(([file]) => isTried(file) && existsSync(join(root, file)))
      .sort(([one], [other]) => one.localeCompare(other))
      .map(([file, changed]) => offeredBy(reader, root, file, changed));
    return {
      targets: each.flatMap((one) => one.targets),
      excused: each.flatMap((one) => one.excused),
      lines: each.reduce((sum, one) => sum + one.lines, 0),
    };
  } finally {
    reader.close();
  }
}

export function countIn(targets: readonly Target[]): number {
  return targets.reduce((sum, target) => sum + target.mutants.length, 0);
}

/** The same targets with at most `most` wrong changes among them all, spread evenly. */
export function limited(targets: readonly Target[], most: number): Target[] {
  const all = targets.flatMap((target) => target.mutants);
  const kept = new Set(spread(all, most));
  return targets
    .map((target) => ({ ...target, mutants: target.mutants.filter((mutant) => kept.has(mutant)) }))
    .filter((target) => target.mutants.length > 0);
}
