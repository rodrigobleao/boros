import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isThere } from "./absent.ts";
import { unobservableIn } from "./marks.ts";
import { mutantsOf, spread } from "./mutants.ts";
import type { Target } from "./outcome.ts";
import type { ChangedLines, ReadPatch } from "./patch.ts";
import { named, type Settings } from "./settings.ts";
import { Reader } from "./source.ts";
import type { Excused } from "./verdict.ts";

/** How a file of TypeScript is named: the code that this tool reads. */
const READ = ".ts";

/** A file that only declares types. It holds no code to try. */
const DECLARATIONS = ".d.ts";

/** Code that this tool does not read: JavaScript, and TypeScript in files of the other kinds. */
const NOT_READ = /\.(?:[cm]?js|jsx|tsx|[cm]ts)$/;

/** Whether a file is among the sources of the project: where its code is, and no test or help of one. */
function isSource(file: string, { sources, tests, notTried }: Settings): boolean {
  return named(file, sources) && !named(file, tests) && !named(file, notTried);
}

/** Whether a file holds code that is tried: a source of the project, in TypeScript. */
export function isTried(file: string, settings: Settings): boolean {
  return file.endsWith(READ) && !file.endsWith(DECLARATIONS) && isSource(file, settings);
}

/** Whether a file holds code of the project that this tool cannot read, and so cannot try. */
export function isNotRead(file: string, settings: Settings): boolean {
  return NOT_READ.test(file) && isSource(file, settings);
}

/** What a change offers: the wrong changes to try in each file, and the lines that say none can be seen. */
export type Offered = {
  readonly targets: readonly Target[];
  readonly excused: readonly Excused[];
  /** The lines that say no test can see them go wrong, and name no kind of line that this tool knows. */
  readonly unkinded: readonly Excused[];
  /** How many lines offer a wrong change, the excused ones among them. */
  readonly lines: number;
};

/** What one file of the change offers. A line that says no test can see it go wrong is not tried, and is named. */
function offeredBy(reader: Reader, root: string, file: string, lines: ReadonlySet<number>): Offered {
  const text = readFileSync(join(root, file), "utf8");
  const all = mutantsOf(file, reader.read(text), lines);
  const offering = new Set(all.map((mutant) => mutant.line));
  const marked = unobservableIn(text).filter(({ line }) => offering.has(line));
  const excused = marked
    .filter(({ kind }) => kind !== undefined)
    .map(({ line, reason }) => ({ file, line, reason }));
  const unkinded = marked
    .filter(({ kind }) => kind === undefined)
    .map(({ line, reason }) => ({ file, line, reason }));
  const silent = new Set(excused.map(({ line }) => line));
  const mutants = all.filter((mutant) => !silent.has(mutant.line));
  const targets = mutants.length === 0 ? [] : [{ file, text, mutants }];
  return { targets, excused, unkinded, lines: offering.size };
}

/**
 * What a change offers, over all its files that hold code to try and are still there, in the order
 * of their names. `root` is the folder of the repository, and the lines are named from there.
 */
export function offeredIn(root: string, lines: ChangedLines, settings: Settings): Offered {
  const reader = new Reader();
  try {
    const each = [...lines]
      .filter(([file]) => isTried(file, settings) && isThere(join(root, file)))
      .sort(([one], [other]) => one.localeCompare(other))
      .map(([file, changed]) => offeredBy(reader, root, file, changed));
    return {
      targets: each.flatMap((one) => one.targets),
      excused: each.flatMap((one) => one.excused),
      unkinded: each.flatMap((one) => one.unkinded),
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

/** What a change does to the code and to the tests, counted apart from the wrong changes it offers. */
export type Touched = {
  /** Lines of code that it adds or rewrites. */
  readonly codeAdded: number;
  /** Lines of code that it takes out. */
  readonly codeRemoved: number;
  /** Test files that it adds, changes or takes out. */
  readonly testFiles: number;
};

/** What a change does to the code that is tried and to the tests, as its patch says. */
export function touchedBy({ added, removed }: ReadPatch, settings: Settings): Touched {
  const codeAdded = [...added].filter(([file]) => isTried(file, settings));
  const codeRemoved = [...removed].filter(([file]) => isTried(file, settings));
  const files = new Set([...added.keys(), ...removed.keys()]);
  return {
    codeAdded: codeAdded.reduce((sum, [, lines]) => sum + lines.size, 0),
    codeRemoved: codeRemoved.reduce((sum, [, count]) => sum + count, 0),
    testFiles: [...files].filter((file) => named(file, settings.tests)).length,
  };
}
