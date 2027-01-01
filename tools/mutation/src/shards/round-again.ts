import {
  VARIABLE_OF_WRONG_CHANGES,
  type WrongChangesToTryAgain,
  WrongChangesToTryAgainSchema,
} from "@boros/kernel";
import { z } from "zod";
import { pairTestsWithPreparation, prepareInCopies } from "../preparation/preparation.ts";
import { countCopiesForTasks, workInCopies } from "../runs/copies.ts";
import { PATIENCE_WITH_WRONG_CHANGES } from "../runs/limits.ts";
import { isNoticedResult, type Outcome, type Test } from "../runs/outcome.ts";
import { runnerOf } from "../runs/tests.ts";
import { filesIn, packageOf } from "../runs/tree.ts";
import { wrongsOf } from "../runs/wrong.ts";
import { countWithOneOrMany } from "../shared/count-words.ts";
import { named, SETTINGS_FILE, type Settings } from "../shared/settings.ts";
import { findWrongChangesNamedAgain } from "../verdict/named-again.ts";
import { tryEachWrongChange, type Ways } from "./round.ts";

function listPaths(paths: readonly string[]): string {
  return paths.join(", ");
}

export function readWrongChangesToTryAgain(value: string | undefined): WrongChangesToTryAgain {
  if (value === undefined)
    throw new Error(
      `--again reads what to try from the variable ${VARIABLE_OF_WRONG_CHANGES}, and it is not set.`,
    );
  let told: unknown;
  try {
    told = JSON.parse(value);
  } catch (error) {
    throw new Error(`The variable ${VARIABLE_OF_WRONG_CHANGES} does not hold JSON. ${String(error)}`);
  }
  const asked = WrongChangesToTryAgainSchema.safeParse(told);
  if (asked.success) return asked.data;
  throw new Error(
    `The variable ${VARIABLE_OF_WRONG_CHANGES} does not hold the refused lines and the changed paths.\n${z.prettifyError(asked.error)}`,
  );
}

function findNamedTests(
  root: string,
  files: readonly string[],
  changedPaths: readonly string[],
  { settings, insideARun }: { readonly settings: Settings; readonly insideARun: boolean },
): Test[] {
  const tests = [...new Set(changedPaths)].filter((path) => named(path, settings.tests));
  if (tests.length === 0)
    throw new Error("None of the changed paths is a test of this project, so nothing could notice anything.");
  const absent = tests.filter((path) => !files.includes(path));
  if (absent.length > 0)
    throw new Error(`These named test files are not in the project: ${listPaths(absent)}`);
  const notRun = insideARun ? tests.filter((path) => named(path, settings.notInARun)) : [];
  if (notRun.length > 0)
    throw new Error(
      `These named test files may not run here, since ${SETTINGS_FILE} names what cannot pass inside a run: ${listPaths(notRun)}`,
    );
  return tests.map((file) => {
    const inPackage = packageOf(root, file);
    return { file, inPackage, runner: runnerOf(root, inPackage) };
  });
}

function refuseToTellByTimeLimit(outcomes: readonly Outcome[]): void {
  if (outcomes.some(({ result }) => !isNoticedResult(result))) return;
  const ended = outcomes.filter(({ result }) => result === "timed out");
  if (ended.length === 0) return;
  const places = ended.map(({ mutant }) => `${mutant.file}:${mutant.line} ${mutant.shown}`);
  throw new Error(
    `The tests had to be ended for taking too long, and no test failed, with a wrong change that went unnoticed inside the limits before. That speaks of a loaded machine and not of a test:\n${places.join("\n")}`,
  );
}

export async function tryNamedWrongChangesAgain(
  root: string,
  { refusedLines, changedPaths }: WrongChangesToTryAgain,
  ways: Omit<Ways, "preparation" | "preparedFolder">,
): Promise<Outcome[]> {
  const { say, patience = PATIENCE_WITH_WRONG_CHANGES, mostCopies, settings } = ways;
  const files = filesIn(root, "", settings.notCopied);
  const tests = findNamedTests(root, files, changedPaths, ways);
  const targets = findWrongChangesNamedAgain(root, files, refusedLines, settings);
  const wrongs = wrongsOf(root, targets);
  const changes = countWithOneOrMany(wrongs.length, "wrong change", "wrong changes");
  say(
    `Mutation: ${changes} to try again, against ${countWithOneOrMany(tests.length, "test file", "test files")} alone.`,
  );
  const count = countCopiesForTasks(wrongs.length, mostCopies);
  return workInCopies(root, { count, notCopied: settings.notCopied }, async (copies) => {
    const preparation = await prepareInCopies(targets, tests, copies, say);
    const plain = pairTestsWithPreparation(tests, preparation);
    const passing = plain.filter((test) => test.kind === "passing");
    const failing = plain.filter((test) => test.kind !== "passing");
    if (passing.length < plain.length)
      throw new Error(
        `These named test files fail with the code as it is: ${listPaths(failing.map(({ file }) => file))}`,
      );
    const tried = await tryEachWrongChange(wrongs, { copies, passing, patience, say }, new Set());
    const outcomes = tried.map(({ outcome }) => outcome);
    refuseToTellByTimeLimit(outcomes);
    return outcomes;
  });
}
