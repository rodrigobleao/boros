import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { timerDelayMs } from "@boros/kernel";
import { COMMAND_FILE, MARKS_VARIABLE } from "./constants.ts";
import { type ExecResult, ExecSpecSchema } from "./exec.ts";
import { readJson } from "./job-files.ts";
import { joinJob } from "./member.ts";
import { startMeasuringTimeTaken } from "./time-taken.ts";

/**
 * The entry point of a job that runs one command: `node exec-main.ts <folder of the job>`.
 * The command is read from the folder. Its output goes where the output of this process goes.
 */
const dir = process.argv.at(-1) ?? "";
const job = joinJob(dir);
const spec = ExecSpecSchema.parse(readJson(join(dir, COMMAND_FILE)));
const environment = { ...spec.env, [MARKS_VARIABLE]: process.env[MARKS_VARIABLE] };

const measureTimeTakenMs = startMeasuringTimeTaken();

type EndingOfCommand = Omit<ExecResult, "tookMs">;

function finishJobWithTimeTaken(ending: EndingOfCommand): never {
  const result: ExecResult = { ...ending, tookMs: measureTimeTakenMs() };
  return job.finish(result);
}

function startCommandOrFinishJob(): ChildProcess {
  try {
    return spawn(spec.program, spec.args, { cwd: spec.cwd, env: environment, stdio: "inherit" });
  } catch (error) {
    return finishJobWithTimeTaken({ exitCode: null, timedOut: false, startError: String(error) });
  }
}

let timedOut = false;
const child = startCommandOrFinishJob();
const limit = setTimeout(() => {
  timedOut = true;
  child.kill("SIGKILL");
}, timerDelayMs(spec.timeoutMs));

function clearLimitAndFinishJob(ending: EndingOfCommand): never {
  clearTimeout(limit);
  return finishJobWithTimeTaken(ending);
}

// A command that is told to stop has nothing to say: it ends, with the command, and leaves no result.
job.stopped.addEventListener("abort", () => {
  child.kill("SIGKILL");
  process.exit();
});

child.once("error", (error) =>
  clearLimitAndFinishJob({ exitCode: null, timedOut, startError: error.message }),
);
child.once("exit", (exitCode) => clearLimitAndFinishJob({ exitCode, timedOut }));
