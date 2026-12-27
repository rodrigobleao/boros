import type { EndingOfGate, GateEvidence } from "@boros/application";
import { describeEnding } from "./gate-ending.ts";
import type { FailedGate } from "./gate-folder.ts";
import { firstLinesOfOutput, refusalsQuotedFromOutput } from "./gate-output.ts";

const EXIT_CODES_OF_A_SHELL_THAT_RAN_NOTHING: readonly number[] = [126, 127];
const EXIT_CODES_OF_DOCKER_THAT_RAN_NOTHING: readonly number[] = [125, 126, 127];

type EndingOfCommandThatStarted = Exclude<EndingOfGate, { kind: "never_started" }>;

export type HoldOfFailedGate = {
  readonly isHeld: boolean;
  readonly isInContainer: boolean;
  doesProbeWork(): Promise<boolean>;
};

async function didCommandRun(ending: EndingOfCommandThatStarted, hold: HoldOfFailedGate): Promise<boolean> {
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
  if (ending.kind === "never_started" || !(await didCommandRun(ending, hold)))
    return { ...left, kind: "could_not_run", ending };
  return { ...left, kind: "failed", ending };
}
