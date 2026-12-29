import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:os";
import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { replaceLinesThatHoldKeys, saidBy } from "@boros/application";
import { MS_PER_SECOND } from "@boros/kernel";
import { EXIT_FAILED } from "../constants.ts";
import { EXIT_TIMEOUT_MS } from "../installation/stop.ts";

export const MAX_LAST_PRINTED_CHARS = 1_500;
export const MAX_REMEMBERED_CHARS = 20 * MAX_LAST_PRINTED_CHARS;
const TIME_FOR_LAST_OUTPUT_MS = MS_PER_SECOND;
const EXIT_CODE_BEFORE_SIGNALS = 128;

export type EndOfServe = {
  readonly exitCode: number;
  readonly how: string;
  readonly lastPrinted: string;
};

export type ServedVersion = {
  readonly pid: number | undefined;
  readonly ended: Promise<EndOfServe>;
  tellToEnd(): void;
  endInTime(): void;
};

export type OutputsOfServe = {
  readonly writeOutput: (text: string) => void;
  readonly writeErrorOutput: (text: string) => void;
};

type CommandOfServe = {
  readonly program: string;
  readonly args: readonly string[];
  readonly timeToEndMs?: number;
  readonly timeForLastOutputMs?: number;
};

function rememberLastPrinted(served: ChildProcessWithoutNullStreams, outputs: OutputsOfServe): () => string {
  let remembered = "";
  const passOn = (stream: Readable, write: (text: string) => void) => {
    const decoder = new StringDecoder();
    stream.on("data", (piece: Buffer) => {
      const text = decoder.write(piece);
      write(text);
      remembered = `${remembered}${text}`.slice(-MAX_REMEMBERED_CHARS);
    });
  };
  passOn(served.stdout, outputs.writeOutput);
  passOn(served.stderr, outputs.writeErrorOutput);
  // why: a key that is cut before it is looked for is no longer known for one; held by "keeps a mark in place of a line that holds a key, also when the cut goes through that line"
  return () => replaceLinesThatHoldKeys(remembered).trimEnd().slice(-MAX_LAST_PRINTED_CHARS);
}

function describeEndOfProcess({
  exitCode,
  signalCode,
}: ChildProcessWithoutNullStreams): Omit<EndOfServe, "lastPrinted"> {
  if (exitCode !== null) return { exitCode, how: `it ended with exit code ${exitCode}` };
  const signal = Number(signalCode && constants.signals[signalCode]);
  return { exitCode: EXIT_CODE_BEFORE_SIGNALS + signal, how: `it was ended by ${signalCode}` };
}

async function waitForEndOfProcess(
  served: ChildProcessWithoutNullStreams,
): Promise<Omit<EndOfServe, "lastPrinted">> {
  try {
    await once(served, "exit");
    return describeEndOfProcess(served);
  } catch (failure) {
    return { exitCode: EXIT_FAILED, how: `it could not be started: ${saidBy(failure)}` };
  }
}

async function followToEnd(
  served: ChildProcessWithoutNullStreams,
  readLastPrinted: () => string,
  timeForLastOutputMs: number,
): Promise<EndOfServe> {
  const lastOutput = Promise.withResolvers<unknown>();
  served.once("close", lastOutput.resolve);
  const end = await waitForEndOfProcess(served);
  // why: what the version left running may hold its output open for as long as it lives; held by "ends with the version, also when what it left running holds its output open"
  AbortSignal.timeout(timeForLastOutputMs).addEventListener("abort", lastOutput.resolve);
  await lastOutput.promise;
  served.stdout.destroy();
  served.stderr.destroy();
  return { ...end, lastPrinted: readLastPrinted() };
}

export function startServedVersion(
  {
    program,
    args,
    timeToEndMs = EXIT_TIMEOUT_MS,
    timeForLastOutputMs = TIME_FOR_LAST_OUTPUT_MS,
  }: CommandOfServe,
  outputs: OutputsOfServe,
): ServedVersion {
  const served = spawn(program, args);
  served.stdin.end();
  const ended = followToEnd(served, rememberLastPrinted(served, outputs), timeForLastOutputMs);
  const tellToEnd = () => {
    served.kill("SIGTERM");
  };
  return {
    pid: served.pid,
    ended,
    tellToEnd,
    endInTime: () => {
      tellToEnd();
      AbortSignal.timeout(timeToEndMs).addEventListener("abort", () => served.kill("SIGKILL"));
    },
  };
}
