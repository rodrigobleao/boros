import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { timerDelayMs } from "@boros/kernel";
import { COMMAND_FILE, MARKS_VARIABLE } from "./constants.ts";
import { type ExecResult, ExecSpecSchema } from "./exec.ts";
import { readJson } from "./job-files.ts";
import { joinJob } from "./member.ts";

/**
 * The entry point of a job that runs one command: `node exec-main.ts <folder of the job>`.
 * The command is read from the folder. Its output goes where the output of this process goes.
 */
const dir = process.argv.at(-1) ?? "";
const job = joinJob(dir);
const spec = ExecSpecSchema.parse(readJson(join(dir, COMMAND_FILE)));
const environment = { ...spec.env, [MARKS_VARIABLE]: process.env[MARKS_VARIABLE] };

function startCommandOrFinishJob(): ChildProcess {
  try {
    return spawn(spec.program, spec.args, { cwd: spec.cwd, env: environment, stdio: "inherit" });
  } catch (error) {
    const notStarted: ExecResult = { exitCode: null, timedOut: false, startError: String(error) };
    return job.finish(notStarted);
  }
}

let timedOut = false;
const child = startCommandOrFinishJob();
const limit = setTimeout(() => {
  timedOut = true;
  child.kill("SIGKILL");
}, timerDelayMs(spec.timeoutMs));

function end(result: ExecResult): never {
  clearTimeout(limit);
  return job.finish(result);
}

// A command that is told to stop has nothing to say: it ends, with the command, and leaves no result.
job.stopped.addEventListener("abort", () => {
  child.kill("SIGKILL");
  process.exit();
});

child.once("error", (error) => end({ exitCode: null, timedOut, startError: error.message }));
child.once("exit", (exitCode) => end({ exitCode, timedOut }));
