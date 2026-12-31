import { type ExecFileException, execFile, spawnSync } from "node:child_process";
import { LARGEST_PROCESS_LIST_BYTES, PROCESS_LIST_TIMEOUT_MS } from "./constants.ts";
import { NoAnswerAboutProcesses } from "./no-answer.ts";

export const PS = "/bin/ps";

export const PLAIN_OUTPUT = { ...process.env, LC_ALL: "C" };

const PS_OPTIONS = {
  env: PLAIN_OUTPUT,
  timeout: PROCESS_LIST_TIMEOUT_MS,
  maxBuffer: LARGEST_PROCESS_LIST_BYTES,
  encoding: "utf8",
} as const;

const CUT_BY_ITS_LIMIT = `ps was cut by its limit of ${PROCESS_LIST_TIMEOUT_MS} ms`;

export type ListOfPs = { readonly rows: string; readonly pid: number | undefined };

type FailureOfPs = { readonly exitCode: number; readonly complaint: string };

export type AnswerOfPs =
  (ListOfPs & { readonly failure?: undefined }) | { readonly rows: string; readonly failure: FailureOfPs };

function describePsEndedBySignal(signal: string): string {
  return `ps was ended by ${signal}`;
}

function describePsWithoutExitCode({ message, signal }: ExecFileException): string {
  return signal ? describePsEndedBySignal(signal) : message;
}

export function askPs(args: readonly string[]): Promise<AnswerOfPs> {
  return new Promise((resolve, reject) => {
    const refuseAnswer = (why: string) => reject(new NoAnswerAboutProcesses(why));
    try {
      const ps = execFile(PS, [...args], PS_OPTIONS, (error, rows) => {
        const { pid } = ps;
        // why: when the limit passes before the exit of ps was handled, Node tells no error and an empty text; held by "is no answer when ps was cut by its limit, whatever came with it"
        const isCut = ps.killed || ps.stdout?.readableEnded === false;
        if (typeof error?.code === "string") refuseAnswer(error.message);
        else if (isCut) refuseAnswer(CUT_BY_ITS_LIMIT);
        else if (error === null) resolve({ rows, pid });
        else if (typeof error.code === "number")
          resolve({ rows, failure: { exitCode: error.code, complaint: error.message } });
        else refuseAnswer(describePsWithoutExitCode(error));
      });
    } catch (error) {
      refuseAnswer(String(error));
    }
  });
}

export async function askPsForList(args: readonly string[]): Promise<ListOfPs> {
  const answer = await askPs(args);
  if (answer.failure !== undefined) throw new NoAnswerAboutProcesses(answer.failure.complaint);
  return answer;
}

export function askPsForListAndBlock(args: readonly string[]): ListOfPs {
  const { error, pid, signal, status, stderr, stdout } = spawnSync(PS, [...args], PS_OPTIONS);
  if (error !== undefined) throw new NoAnswerAboutProcesses(error.message);
  if (signal) throw new NoAnswerAboutProcesses(describePsEndedBySignal(signal));
  if (status !== 0) throw new NoAnswerAboutProcesses(stderr);
  return { rows: stdout, pid };
}
