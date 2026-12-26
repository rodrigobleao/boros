import type { EndingOfGate, GateEvidence } from "@boros/application";
import type { ExecResult } from "@boros/jobs";
import type { FailedGate } from "./gate-folder.ts";
import { firstLinesOfOutput, refusalsQuotedFromOutput } from "./gate-output.ts";

const EXIT_CODES_OF_A_SHELL_THAT_RAN_NOTHING: readonly number[] = [126, 127];
const EXIT_CODES_OF_DOCKER_THAT_RAN_NOTHING: readonly number[] = [125, 126, 127];

export type HoldOfFailedGate = {
  readonly isHeld: boolean;
  readonly isInContainer: boolean;
  doesProbeWork(): Promise<boolean>;
};

function describeEnding(result: ExecResult): EndingOfGate {
  if (result.startError !== undefined) return { kind: "never_started", why: result.startError };
  if (result.timedOut) return { kind: "timed_out" };
  if (result.exitCode === null) return { kind: "signalled" };
  return { kind: "exited", exitCode: result.exitCode };
}

async function didCommandRun(ending: EndingOfGate, hold: HoldOfFailedGate): Promise<boolean> {
  const ranNothing = hold.isInContainer
    ? EXIT_CODES_OF_DOCKER_THAT_RAN_NOTHING
    : EXIT_CODES_OF_A_SHELL_THAT_RAN_NOTHING;
  if (ending.kind === "exited" && ranNothing.includes(ending.exitCode)) return false;
  return hold.isInContainer || hold.doesProbeWork();
}

export async function gatherEvidence(
  { gate, result }: FailedGate,
  output: string,
  hold: HoldOfFailedGate,
): Promise<GateEvidence> {
  const refusals = hold.isHeld ? await refusalsQuotedFromOutput(output) : [];
  const left = {
    gate: gate.name,
    firstLines: await firstLinesOfOutput(output),
    ...(refusals.length === 0 ? {} : { refusals }),
  };
  const ending = describeEnding(result);
  if (ending.kind === "never_started") return { ...left, kind: "could_not_run", ending };
  const ran = await didCommandRun(ending, hold);
  return { ...left, kind: ran ? "failed" : "could_not_run", ending };
}
