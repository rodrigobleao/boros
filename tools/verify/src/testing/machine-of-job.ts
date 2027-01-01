import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  CACHE_RESTORE_ACTION_PREFIX,
  type FilesOfTest,
  folderHolding,
  isDownloadOfArtifacts,
  runStepInFolder,
  UPLOAD_ACTION_PREFIX,
} from "./mutation-shards.ts";
import type { StepOfVerifyWorkflow } from "./verify-workflow.ts";
import { doesStepRun } from "./workflow-conditions.ts";

const CACHE_SAVE_ACTION_PREFIX = "actions/cache/save@";

const EXPRESSION = /\$\{\{ ([\w.]+) \}\}/g;
const PREFIX_OF_VARIABLES = "env.";
const ANY_TEXT_OF_A_PATTERN = "*";

export type ForgeOfRun = Readonly<{
  kept: Map<string, FilesOfTest>;
  looksUntilReadable: Map<string, number>;
  cache: Map<string, string>;
}>;

export type StartOfMachine = Readonly<{
  attempt: number;
  namedValues: Readonly<Record<string, string>>;
  variables: Readonly<Record<string, string>>;
  toldToPrograms: Readonly<Record<string, string>>;
  programs: FilesOfTest;
}>;

function doesNameMatchPattern(name: string, pattern: string): boolean {
  const [start = "", ...others] = pattern.split(ANY_TEXT_OF_A_PATTERN);
  if (others.join() !== "") throw new Error(`These tests cannot read the pattern ${pattern}.`);
  return others.length === 0 ? name === start : name.startsWith(start);
}

function canArtifactBeRead({ looksUntilReadable }: ForgeOfRun, name: string): boolean {
  const looks = looksUntilReadable.get(name) ?? 0;
  looksUntilReadable.set(name, looks - 1);
  return looks <= 0;
}

function readFilesAt(path: string): FilesOfTest {
  const files = statSync(path).isDirectory() ? readdirSync(path).map((name) => join(path, name)) : [path];
  return Object.fromEntries(files.map((file) => [basename(file), readFileSync(file, "utf8")]));
}

function writeFileInNewFolder(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export function startMachineOfJob(forge: ForgeOfRun, start: StartOfMachine) {
  const folder = folderHolding({});
  const variables = new Map(Object.entries(start.variables));
  const pauses: number[] = [];
  const said: string[] = [];
  let hasStepFailed = false;

  function valueOfName(name: string): string {
    if (name === "runner.temp") return folder;
    if (name.startsWith(PREFIX_OF_VARIABLES))
      return variables.get(name.slice(PREFIX_OF_VARIABLES.length)) ?? "";
    const named = start.namedValues[name];
    if (named === undefined) throw new Error(`These tests do not know what ${name} is in a step.`);
    return named;
  }

  const fillExpressionsIn = (written: unknown) =>
    String(written).replace(EXPRESSION, (_, name: string) => valueOfName(name));

  function takeScript(step: StepOfVerifyWorkflow): boolean {
    const ofStep = Object.entries(step.env ?? {}).map(([name, given]) => [name, fillExpressionsIn(given)]);
    const ended = runStepInFolder(step, folder, {
      variables: { ...Object.fromEntries(variables), ...Object.fromEntries(ofStep), ...start.toldToPrograms },
      programs: start.programs,
    });
    for (const [name, told] of Object.entries(ended.variables)) variables.set(name, told);
    pauses.push(...ended.pauses);
    said.push(...ended.said);
    return ended.status === 0;
  }

  function bringArtifacts(given: Readonly<Record<string, unknown>>): boolean {
    const names = [...forge.kept.keys()].filter((name) =>
      doesNameMatchPattern(name, String(given["pattern"])),
    );
    for (const name of names.filter((matching) => canArtifactBeRead(forge, matching))) {
      const inFolder = given["merge-multiple"] === true ? "" : name;
      for (const [file, text] of Object.entries(forge.kept.get(name) ?? {}))
        writeFileInNewFolder(resolve(folder, fillExpressionsIn(given["path"]), inFolder, file), text);
    }
    return true;
  }

  function keepArtifact(given: Readonly<Record<string, unknown>>): boolean {
    const name = fillExpressionsIn(given["name"]);
    const path = resolve(folder, fillExpressionsIn(given["path"]));
    if (!existsSync(path)) return true;
    if (forge.kept.has(name) && given["overwrite"] !== true) return false;
    forge.kept.set(name, readFilesAt(path));
    return true;
  }

  function restoreFromCache(given: Readonly<Record<string, unknown>>): boolean {
    const prefixes = [given["key"], given["restore-keys"]].map(fillExpressionsIn);
    const newestFirst = [...forge.cache.keys()].reverse();
    const found = prefixes.flatMap((prefix) => newestFirst.filter((key) => key.startsWith(prefix)))[0];
    if (found !== undefined)
      writeFileInNewFolder(resolve(folder, fillExpressionsIn(given["path"])), forge.cache.get(found) ?? "");
    return true;
  }

  function saveInCache(given: Readonly<Record<string, unknown>>): boolean {
    const key = fillExpressionsIn(given["key"]);
    const path = resolve(folder, fillExpressionsIn(given["path"]));
    if (forge.cache.has(key) || !existsSync(path)) return false;
    forge.cache.set(key, readFileSync(path, "utf8"));
    return true;
  }

  function takeAction(step: StepOfVerifyWorkflow): boolean {
    const given = step.with ?? {};
    if (isDownloadOfArtifacts(step)) return bringArtifacts(given);
    if (step.uses?.startsWith(UPLOAD_ACTION_PREFIX)) return keepArtifact(given);
    if (step.uses?.startsWith(CACHE_RESTORE_ACTION_PREFIX)) return restoreFromCache(given);
    if (step.uses?.startsWith(CACHE_SAVE_ACTION_PREFIX)) return saveInCache(given);
    throw new Error(`These tests do not know the action ${step.uses}.`);
  }

  function takeSteps(steps: readonly StepOfVerifyWorkflow[]): void {
    for (const step of steps) {
      const state = {
        variables: Object.fromEntries(variables),
        runAttempt: String(start.attempt),
        hasStepFailed,
      };
      if (!doesStepRun(step, state)) continue;
      const hasSucceeded = step.uses === undefined ? takeScript(step) : takeAction(step);
      if (!hasSucceeded && step["continue-on-error"] !== true) hasStepFailed = true;
    }
  }

  return { takeSteps, pauses, said, hasFailed: () => hasStepFailed };
}
