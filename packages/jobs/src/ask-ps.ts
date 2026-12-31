import { type ExecFileException, execFile, spawnSync } from "node:child_process";
import type { AnswerOfPs } from "./answers-about-process.ts";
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

type PsAsked = { readonly answer: AnswerOfPs; readonly pid?: number | undefined };

function describePsEndedBySignal(signal: string): string {
  return `ps was ended by ${signal}`;
}

function describeAnswerOfPs(
  error: ExecFileException | null,
  printed: string,
  isCutByLimit: boolean,
): AnswerOfPs {
  if (typeof error?.code === "string") return { kind: "ps_not_asked", why: error.message };
  if (typeof error?.code === "number") {
    return { kind: "ps_exited", exitCode: error.code, isCutByLimit, printed, complaint: error.message };
  }
  if (error?.signal) return { kind: "ps_signalled", signal: error.signal, isCutByLimit, printed };
  if (isCutByLimit) return { kind: "ps_cut_before_exit", printed };
  if (error !== null) return { kind: "ps_not_asked", why: error.message };
  return { kind: "ps_exited", exitCode: 0, isCutByLimit, printed };
}

export function askPs(args: readonly string[]): Promise<PsAsked> {
  return new Promise((resolve) => {
    try {
      const ps = execFile(PS, [...args], PS_OPTIONS, (error, rows) => {
        // why: when the limit passes before the exit of ps was handled, Node tells no error and an empty text; held by "is no answer when ps was cut by its limit, whatever came with it"
        const isCut = ps.killed || ps.stdout?.readableEnded === false;
        resolve({ answer: describeAnswerOfPs(error, rows, isCut), pid: ps.pid });
      });
    } catch (error) {
      resolve({ answer: { kind: "ps_not_asked", why: String(error) } });
    }
  });
}

export function rowsOfBelievedPs(answer: AnswerOfPs): string {
  switch (answer.kind) {
    case "ps_not_asked":
      throw new NoAnswerAboutProcesses(answer.why);
    case "ps_cut_before_exit":
      throw new NoAnswerAboutProcesses(CUT_BY_ITS_LIMIT);
    case "ps_signalled":
      throw new NoAnswerAboutProcesses(
        answer.isCutByLimit ? CUT_BY_ITS_LIMIT : describePsEndedBySignal(answer.signal),
      );
    case "ps_exited":
      if (answer.isCutByLimit) throw new NoAnswerAboutProcesses(CUT_BY_ITS_LIMIT);
      if (answer.complaint !== undefined) throw new NoAnswerAboutProcesses(answer.complaint);
      return answer.printed;
  }
}

export async function askPsForList(args: readonly string[]): Promise<ListOfPs> {
  const { answer, pid } = await askPs(args);
  return { rows: rowsOfBelievedPs(answer), pid };
}

export function askPsForListAndBlock(args: readonly string[]): ListOfPs {
  const { error, pid, signal, status, stderr, stdout } = spawnSync(PS, [...args], PS_OPTIONS);
  if (error !== undefined) throw new NoAnswerAboutProcesses(error.message);
  if (signal) throw new NoAnswerAboutProcesses(describePsEndedBySignal(signal));
  if (status !== 0) throw new NoAnswerAboutProcesses(stderr);
  return { rows: stdout, pid };
}
