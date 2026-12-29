import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { PLAIN_RUNS } from "../constants.ts";
import { countCopiesForTasks, shareTasksAmongCopies, workInCopies } from "../runs/copies.ts";
import { LIMITS_ON_CODE_AS_IT_IS } from "../runs/limits.ts";
import type { Copy, Preparation, PreparedTest, Target, Test } from "../runs/outcome.ts";
import { forget, markScopes, reached } from "../runs/reach.ts";
import { runnerOf, runTests } from "../runs/tests.ts";
import { packageOf, testFilesIn } from "../runs/tree.ts";
import { named, type Settings } from "../shared/settings.ts";

export type TestsOfChange = { readonly toRun: readonly Test[]; readonly notRun: readonly Test[] };

export type WaysToPrepare = {
  readonly say: (line: string) => void;
  readonly mostCopies?: number | undefined;
  readonly settings: Settings;
};

export function findTestsOfChange(
  root: string,
  targets: readonly Target[],
  settings: Settings,
  insideARun: boolean,
): TestsOfChange {
  const packages = [...new Set(targets.map((target) => packageOf(root, target.file)))];
  const tests = packages.flatMap((inPackage) => {
    const runner = runnerOf(root, inPackage);
    return testFilesIn(root, inPackage, settings).map((file) => ({ file, inPackage, runner }));
  });
  const notRun = insideARun ? tests.filter((test) => named(test.file, settings.notInARun)) : [];
  return { toRun: tests.filter((test) => !notRun.includes(test)), notRun };
}

function writeTargetsInCopies(
  copies: readonly Copy[],
  targets: readonly Target[],
  textFor: (target: Target, copy: Copy) => string,
): void {
  for (const copy of copies) {
    for (const target of targets) writeFileSync(join(copy.dir, target.file), textFor(target, copy));
  }
}

function markTarget({ file, text, mutants }: Target, copy: Copy): string {
  const scopes = mutants.map((mutant) => mutant.scope);
  return markScopes(text, scopes, file, copy.marks);
}

async function runTestOnMarkedCode({ file, inPackage, runner }: Test, copy: Copy): Promise<PreparedTest> {
  let output = "";
  for (let run = 0; run < PLAIN_RUNS; run += 1) {
    forget(copy.marks);
    const tests = await runTests(copy.dir, [file], LIMITS_ON_CODE_AS_IT_IS, runner);
    if (tests.ending === "passed") {
      return { kind: "passing", file, inPackage, ms: tests.ms, reached: reached(copy.marks) };
    }
    output = tests.output;
  }
  return { kind: "failing", file, inPackage, output };
}

export async function prepareInCopies(
  targets: readonly Target[],
  tests: readonly Test[],
  copies: readonly Copy[],
  say: (line: string) => void,
): Promise<Preparation> {
  const many = copies.length === 1 ? "1 copy" : `${copies.length} copies`;
  say(`Running the tests of the packages on the code as it is, in ${many}, to see which code each one runs.`);
  writeTargetsInCopies(copies, targets, markTarget);
  const preparation = await shareTasksAmongCopies(tests, copies, runTestOnMarkedCode);
  writeTargetsInCopies(copies, targets, (target) => target.text);
  return preparation;
}

export async function prepareRound(
  root: string,
  targets: readonly Target[],
  tests: readonly Test[],
  { say, mostCopies, settings }: WaysToPrepare,
): Promise<Preparation> {
  const count = countCopiesForTasks(tests.length, mostCopies);
  return workInCopies(root, { count, notCopied: settings.notCopied }, (copies) =>
    prepareInCopies(targets, tests, copies, say),
  );
}

type PlaceOfTest = Pick<Test, "file" | "inPackage">;

export function isSameTest(one: PlaceOfTest, other: PlaceOfTest): boolean {
  return one.file === other.file && one.inPackage === other.inPackage;
}

export function pairTestsWithPreparation(
  tests: readonly Test[],
  preparation: Preparation,
): (Test & PreparedTest)[] {
  return tests.map((test) => {
    const prepared = preparation.find((one) => isSameTest(one, test));
    if (prepared === undefined)
      throw new Error(
        `The preparation that this round was given says nothing of ${test.file}, which has to run on the code as it is first.`,
      );
    return { ...test, ...prepared };
  });
}
