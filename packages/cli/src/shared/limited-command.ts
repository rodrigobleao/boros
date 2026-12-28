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
  readonly timeToClearMs?: number;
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
  { exitCode, signalCode, killed: wasToldToClear }: ChildProcess,
  limitOrStop: AbortSignal,
): string {
  if (exitCode !== null && !wasToldToClear) return `${program} ended with ${exitCode}.`;
  if (!limitOrStop.aborted) return `${program} ended with ${signalCode}.`;
  if (limitOrStop.reason === stop.reason) return describeProgramStopped(program);
  return `${program} was ended at its time limit of ${timeoutMs} ms.`;
}

function killGroupUnlessProgramExitsWithin(child: ChildProcess, timeToClearMs: number): void {
  const kill = setTimeout(() => killGroup(Number(child.pid)), timeToClearMs);
  child.once("exit", () => clearTimeout(kill));
}

async function followProgramToItsEnd(command: LimitedCommand): Promise<EndOfLimitedCommand> {
  const { program, args, folder, timeoutMs, timeToClearMs, stop } = command;
  const child = spawn(program, args, { cwd: folder, detached: true, stdio: ["ignore"] });
  const limitOrStop = AbortSignal.any([AbortSignal.timeout(timeoutMs), stop]);
  const endProgramWithItsChildren = () => killGroup(Number(child.pid));
  const endProgramWithTimeToClear = () => {
    // why: a program that clears up may need the children it has or starts for that, so its group is not told; held by "leaves a program the children it needs to clear up"
    const wasToldToClear = timeToClearMs !== undefined && child.kill("SIGTERM");
    if (wasToldToClear) killGroupUnlessProgramExitsWithin(child, timeToClearMs);
    else endProgramWithItsChildren();
  };
  limitOrStop.addEventListener("abort", endProgramWithTimeToClear);
  // why: on macOS a child that is being started while its group is killed outlives the kill; held by "ends what a program left running when it ended"
  child.once("exit", endProgramWithItsChildren);
  const outputs = child.stdio.filter((stream) => stream instanceof Readable);
  const [, ...printed] = await Promise.all([once(child, "close"), ...outputs.reverse().map(text)]);
  limitOrStop.removeEventListener("abort", endProgramWithTimeToClear);
  if (child.exitCode === 0 && !child.killed)
    return { succeeded: true, output: joinPrintedPartsByLine(printed) };
  const why = describeWhyProgramFailed(command, child, limitOrStop);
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
