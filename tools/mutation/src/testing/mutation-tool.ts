import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync, readFileSync } from "node:fs";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";

const PROGRAM_OF_MUTATION_TOOL = fileURLToPath(new URL("../cli.ts", import.meta.url));

function environmentOutsideARun(): NodeJS.ProcessEnv {
  const {
    BOROS_PATCH: _patch,
    BOROS_WRONG_CHANGES: _again,
    CLAUDECODE: _agent,
    SANDBOX_RUNTIME: _sandbox,
    ...env
  } = process.env;
  return env;
}

export function runMutationTool(args: readonly string[], variables: Readonly<Record<string, string>> = {}) {
  const ended = spawnSync(process.execPath, [PROGRAM_OF_MUTATION_TOOL, ...args], {
    env: { ...environmentOutsideARun(), ...variables },
    encoding: "utf8",
  });
  return { status: ended.status, printed: ended.stdout, usage: ended.stderr };
}

export async function runMutationToolBesideOthers(args: readonly string[]) {
  const tool = spawn(process.execPath, [PROGRAM_OF_MUTATION_TOOL, ...args], {
    env: environmentOutsideARun(),
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ended = once(tool, "close");
  const printed = await text(tool.stdout);
  await ended;
  return { status: tool.exitCode, printed };
}

export function runMutationToolPrintingToFile(args: readonly string[], file: string) {
  const env = environmentOutsideARun();
  const output = openSync(file, "w");
  try {
    const ended = spawnSync(process.execPath, [PROGRAM_OF_MUTATION_TOOL, ...args], {
      env,
      stdio: ["ignore", output, "inherit"],
    });
    return { status: ended.status, printed: readFileSync(file, "utf8") };
  } finally {
    closeSync(output);
  }
}

export const LINE_WITH_TIME_OF_BREAKING =
  /^Breaking each changed file at its top, to see that a test fails, took \d+ s\.$/m;

export function leaveOutTimeOfRound(printed: string): string {
  return printed.replace(LINE_WITH_TIME_OF_BREAKING, "").replace(/The round took \d+ s\./, "");
}
