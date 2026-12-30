import type { EndingOfGate, GateOfRound, GateSpec, OutcomeOfGateNotPassed } from "@boros/application";
import { type ExecResult, PathLeadsElsewhere } from "@boros/jobs";
import { MAX_GATE_DETAIL_CHARS } from "@boros/kernel";
import { didGatePass } from "./gate-folder.ts";
import { beginningOfOutput, endOfOutput } from "./gate-output.ts";

const SIGNAL_EXIT_CODE_BASE = 128;
const HIGHEST_SIGNAL_NUMBER = 31;

const NOTHING_PRINTED = "It printed nothing.";

type EndingOfCommandThatRan = Extract<EndingOfGate, { kind: "exited" | "timed_out" }>;

function isExitCodeOfSignal(exitCode: number): boolean {
  return exitCode > SIGNAL_EXIT_CODE_BASE && exitCode <= SIGNAL_EXIT_CODE_BASE + HIGHEST_SIGNAL_NUMBER;
}

export function describeEnding({ startError, timedOut, exitCode }: ExecResult): EndingOfGate {
  if (startError !== undefined) return { kind: "never_started", why: startError };
  if (timedOut) return { kind: "timed_out" };
  if (exitCode === null || isExitCodeOfSignal(exitCode)) return { kind: "signalled", exitCode };
  return { kind: "exited", exitCode };
}

async function endingIfCommandRan(
  ending: EndingOfGate,
  outputFile: string,
): Promise<EndingOfCommandThatRan | undefined> {
  if (ending.kind === "exited") return ending;
  if (ending.kind !== "timed_out") return undefined;
  return (await beginningOfOutput(outputFile)) === "" ? undefined : ending;
}

function sayEndingInWords({ timeoutMs }: GateSpec, ending: EndingOfGate): string {
  switch (ending.kind) {
    case "never_started":
      return `could not start: ${ending.why}`;
    case "timed_out":
      return `stopped after ${timeoutMs} ms`;
    case "signalled":
      return `ended by a signal, with ${ending.exitCode === null ? "no exit code" : `exit code ${ending.exitCode}`}`;
    case "exited":
      return `exit code ${ending.exitCode}`;
  }
}

function describeGateThatFailed(endOfItsOutput: string, words: string): string {
  const room = MAX_GATE_DETAIL_CHARS - words.length - 1;
  return `${endOfItsOutput.trimEnd().slice(-room)}\n${words}`;
}

function describeGateThatCouldNotRun(beginningOfItsOutput: string, words: string): string {
  const printed = beginningOfItsOutput === "" ? NOTHING_PRINTED : beginningOfItsOutput;
  return `${words}\n${printed}`.slice(0, MAX_GATE_DETAIL_CHARS).trimEnd();
}

async function outcomeOfGateNotPassed(
  gate: GateOfRound,
  result: ExecResult,
  outputFile: string,
): Promise<OutcomeOfGateNotPassed> {
  const ending = describeEnding(result);
  const words = sayEndingInWords(gate, ending);
  if (gate.judgesNoWork || (await endingIfCommandRan(ending, outputFile)) === undefined) {
    const detail = describeGateThatCouldNotRun(await beginningOfOutput(outputFile), words);
    return { kind: "could_not_run", gate: gate.name, detail };
  }
  const detail = describeGateThatFailed(await endOfOutput(outputFile), words);
  return { kind: "failed", gate: gate.name, detail };
}

export async function outcomeUnlessGatePassed(
  gate: GateOfRound,
  outputFile: string,
  runGate: () => Promise<ExecResult>,
): Promise<OutcomeOfGateNotPassed | undefined> {
  try {
    const result = await runGate();
    return didGatePass(result) ? undefined : await outcomeOfGateNotPassed(gate, result, outputFile);
  } catch (failure) {
    if (!(failure instanceof PathLeadsElsewhere)) throw failure;
    const detail = failure.message.slice(0, MAX_GATE_DETAIL_CHARS);
    return { kind: "could_not_run", gate: gate.name, detail };
  }
}
