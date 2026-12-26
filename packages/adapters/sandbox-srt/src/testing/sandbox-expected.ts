import { saidBy } from "@boros/application";
import type { ExecResult } from "@boros/jobs";
import type { EndedCommand } from "./held-commands.ts";

const MARK_OF_A_SANDBOXED_COMMAND = "SANDBOX_RUNTIME";
const SHOWN_END_OF_OUTPUT_CHARS = 2000;

export type ProbeEnding =
  | { readonly kind: "ran"; readonly result: ExecResult | undefined; readonly output: string }
  | { readonly kind: "could-not-run"; readonly why: string };

export async function waitForEndingOfProbe(probe: Promise<EndedCommand>): Promise<ProbeEnding> {
  try {
    const { result, output } = await probe;
    return { kind: "ran", result, output };
  } catch (error) {
    return { kind: "could-not-run", why: saidBy(error) };
  }
}

function describeResultOfProbe(result: ExecResult | undefined): string {
  if (result === undefined) return "ended with no result";
  const stopped = result.timedOut ? ", stopped by its time limit" : "";
  const notStarted = result.startError === undefined ? "" : `, not started: ${result.startError}`;
  return `ended with exit code ${result.exitCode}${stopped}${notStarted}`;
}

function describeEndingOfProbe(probe: ProbeEnding): string {
  if (probe.kind === "could-not-run") return `could not be run: ${probe.why}`;
  const endOfOutput = probe.output.slice(-SHOWN_END_OF_OUTPUT_CHARS);
  return `${describeResultOfProbe(probe.result)}. The end of its output:\n${endOfOutput || "(nothing)"}`;
}

export function requireSandboxWhereExpected(
  platform: NodeJS.Platform,
  environment: Readonly<Record<string, string | undefined>>,
  probe: ProbeEnding,
): boolean {
  if (probe.kind === "ran" && probe.result?.exitCode === 0) return true;
  const isExpected = platform === "darwin" && environment[MARK_OF_A_SANDBOXED_COMMAND] === undefined;
  if (!isExpected) return false;
  throw new Error(
    `macOS always has what the sandbox needs, and the probe of this suite did not pass: it ${describeEndingOfProbe(probe)}`,
  );
}
