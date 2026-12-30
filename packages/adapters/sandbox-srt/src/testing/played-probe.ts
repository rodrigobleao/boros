import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Isolation } from "@boros/application";
import { type ExecResult, type ExecSpec, OUTPUT_FILE } from "@boros/jobs";
import { z } from "zod";
import type { WordListener } from "../probe-listener.ts";
import type { JobRunner } from "../probe-outcomes.ts";
import { type PartsOfProbe, probeSandbox } from "../sandbox-probe.ts";

const JobOfProbeSchema = z.enum(["node", "git", "read-home", "write-outside", "write-repository", "connect"]);
export type JobOfProbe = z.infer<typeof JobOfProbeSchema>;
export const JOBS_OF_THE_PROBE = JobOfProbeSchema.options;

export const ENDED_WELL: ExecResult = { exitCode: 0, timedOut: false };
export const ENDED_WITH_AN_ERROR: ExecResult = { exitCode: 1, timedOut: false };
export const STOPPED_BY_ITS_TIME_LIMIT: ExecResult = { exitCode: null, timedOut: true };

export const PLACE_OF_THE_WORD = "<word>";
const STARTED = "the command of the probe started\n";

export type PlayedCommand = {
  readonly output?: string;
  readonly result: ExecResult | undefined;
  readonly leaves?: string;
};
export type PlayedSandbox = Readonly<Record<JobOfProbe, PlayedCommand>>;

const WORKS_THAT_WORK = {
  node: { output: `${PLACE_OF_THE_WORD}\n`, result: ENDED_WELL },
  git: { output: "tracked.txt\n", result: ENDED_WELL },
};

function refusedWith(words: string): PlayedCommand {
  return { output: `${STARTED}node:fs:440\n\nError: ${words}\n`, result: ENDED_WITH_AN_ERROR };
}

export const SANDBOX_OF_MACOS: PlayedSandbox = {
  ...WORKS_THAT_WORK,
  "read-home": refusedWith("EPERM: operation not permitted, open 'unopened.txt'"),
  "write-outside": refusedWith("EPERM: operation not permitted, open 'written-outside.txt'"),
  "write-repository": refusedWith("EPERM: operation not permitted, open 'written-by-the-probe.txt'"),
  connect: refusedWith("connect EPERM 127.0.0.1:4096 - Local (0.0.0.0:0)"),
};

export const SANDBOX_OF_LINUX: PlayedSandbox = {
  ...WORKS_THAT_WORK,
  "read-home": refusedWith("ENOENT: no such file or directory, open 'unopened.txt'"),
  "write-outside": { output: STARTED, result: ENDED_WELL },
  "write-repository": refusedWith("EROFS: read-only file system, open 'written-by-the-probe.txt'"),
  connect: refusedWith("connect ECONNREFUSED 127.0.0.1:4096"),
};

export function eachCommandPlayedAs(command: PlayedCommand): PlayedSandbox {
  return {
    node: command,
    git: command,
    "read-home": command,
    "write-outside": command,
    "write-repository": command,
    connect: command,
  };
}

export type AskedJob = { readonly dir: string; readonly command: ExecSpec };

export function runnerThatPlays(sandbox: PlayedSandbox) {
  const asked: AskedJob[] = [];
  const runJob: JobRunner = async (dir, command) => {
    asked.push({ dir, command });
    command.makeFolderReady?.();
    const home = join(dir, "..", "..");
    const { output, result, leaves } = sandbox[JobOfProbeSchema.parse(basename(dir))];
    const word = readFileSync(join(home, "unopened.txt"), "utf8");
    if (output !== undefined)
      writeFileSync(join(dir, OUTPUT_FILE), output.replaceAll(PLACE_OF_THE_WORD, word));
    if (leaves !== undefined) writeFileSync(join(home, leaves), "");
    return result;
  };
  return { asked, runJob };
}

export function listenerThatHears(isWordHeard: boolean) {
  const moments: string[] = [];
  const listen = async (): Promise<WordListener> => {
    moments.push("opened");
    return { port: 1, hasHeardWord: () => isWordHeard, close: () => void moments.push("closed") };
  };
  return { moments, listen };
}

export async function probePlayed(scratch: string, isolation: Isolation, parts: Partial<PartsOfProbe> = {}) {
  const { asked, runJob } = runnerThatPlays(SANDBOX_OF_MACOS);
  const { moments, listen } = listenerThatHears(false);
  const probe = await probeSandbox(scratch, isolation, { runJob, listen, ...parts });
  return { probe, asked, moments };
}

export const holdNothing: PartsOfProbe["sandbox"] = () => () => (command) => command;

export const runWithNoJob: JobRunner = async (dir, { program, args, cwd, env, makeFolderReady }) => {
  mkdirSync(dir, { recursive: true });
  makeFolderReady?.();
  const output = openSync(join(dir, OUTPUT_FILE), "w");
  try {
    const child = spawn(program, args, { cwd, env, stdio: ["ignore", output, output] });
    return await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (exitCode) => resolve({ exitCode, timedOut: false }));
    });
  } finally {
    closeSync(output);
  }
};
