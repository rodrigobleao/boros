import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { killGroup } from "@boros/jobs";

export type LimitedCommand = {
  readonly program: string;
  readonly args: readonly string[];
  readonly folder?: string;
  readonly timeoutMs: number;
  readonly stop: AbortSignal;
};

export type EndOfLimitedCommand = { readonly succeeded: boolean; readonly output: string };

function joinPrintedPartsByLine(parts: readonly string[]): string {
  return parts
    .map((part) => part.trimEnd())
    .filter((part) => part !== "")
    .join("\n");
}

function describeProgramStopped(program: string): string {
  return `${program} was stopped.`;
}

function describeWhyProgramFailed(
  { program, timeoutMs, stop }: LimitedCommand,
  { exitCode, signalCode }: ChildProcess,
  limit: AbortSignal,
): string {
  if (exitCode !== null) return `${program} ended with ${exitCode}.`;
  if (stop.aborted) return describeProgramStopped(program);
  if (limit.aborted) return `${program} was ended at its time limit of ${timeoutMs} ms.`;
  return `${program} ended with ${signalCode}.`;
}

async function followProgramToItsEnd(command: LimitedCommand): Promise<EndOfLimitedCommand> {
  const { program, args, folder, timeoutMs, stop } = command;
  const child = spawn(program, args, { cwd: folder, detached: true, stdio: ["ignore"] });
  const limit = AbortSignal.timeout(timeoutMs);
  const limitOrStop = AbortSignal.any([limit, stop]);
  const endProgramWithItsChildren = () => killGroup(Number(child.pid));
  limitOrStop.addEventListener("abort", endProgramWithItsChildren);
  // why: on macOS a child that is being started while its group is killed outlives the kill; held by "ends what a program left running when it ended"
  child.once("exit", endProgramWithItsChildren);
  const outputs = child.stdio.filter((stream) => stream instanceof Readable);
  const [, ...printed] = await Promise.all([once(child, "close"), ...outputs.reverse().map(text)]);
  limitOrStop.removeEventListener("abort", endProgramWithItsChildren);
  if (child.exitCode === 0) return { succeeded: true, output: joinPrintedPartsByLine(printed) };
  const why = describeWhyProgramFailed(command, child, limit);
  return { succeeded: false, output: joinPrintedPartsByLine([...printed, why]) };
}

export async function runProgramWithinTimeLimit(command: LimitedCommand): Promise<EndOfLimitedCommand> {
  const { program, stop } = command;
  if (stop.aborted) return { succeeded: false, output: describeProgramStopped(program) };
  try {
    return await followProgramToItsEnd(command);
  } catch (error) {
    return { succeeded: false, output: `${program} could not be started: ${error}.` };
  }
}
