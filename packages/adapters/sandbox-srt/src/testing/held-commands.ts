import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type ExecResult, type ExecWrapper, OUTPUT_FILE, runCommand } from "@boros/jobs";

const COMMAND_TIME_LIMIT_MS = 30_000;
const SLOWEST_LOOK_AT_A_JOB_MS = 50;

export type CommandLine = readonly [program: string, ...args: string[]];

export type EndedCommand = {
  readonly dir: string;
  readonly result: ExecResult | undefined;
  readonly output: string;
};

export type HeldCommandRunner = (
  wrap: ExecWrapper,
  command: CommandLine,
  environment?: Readonly<Record<string, string>>,
) => Promise<EndedCommand>;

export function runnerOfHeldCommands(folderOfJobs: string, workspace: string): HeldCommandRunner {
  let jobs = 0;
  return async (wrap, [program, ...args], environment = {}) => {
    const dir = join(folderOfJobs, `job-${++jobs}`);
    const spec = {
      program,
      args,
      cwd: workspace,
      env: { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "", ...environment },
      timeoutMs: COMMAND_TIME_LIMIT_MS,
    };
    const result = await runCommand(dir, wrap(spec, dir), SLOWEST_LOOK_AT_A_JOB_MS);
    const outputFile = join(dir, OUTPUT_FILE);
    return { dir, result, output: existsSync(outputFile) ? readFileSync(outputFile, "utf8") : "" };
  };
}

export function scriptThatPrintsFile(path: string): string {
  return `process.stdout.write(require("node:fs").readFileSync(${JSON.stringify(path)}, "utf8"))`;
}

export function scriptThatWritesFile(path: string): string {
  return `require("node:fs").writeFileSync(${JSON.stringify(path)}, "written")`;
}
