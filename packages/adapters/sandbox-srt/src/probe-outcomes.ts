import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { saidBy } from "@boros/application";
import { type ExecResult, type HeldCommand, OUTPUT_FILE } from "@boros/jobs";

const TOLD_END_OF_OUTPUT_CHARS = 2_000;

export const LINE_OF_STARTED_COMMAND = "the command of the probe started";

export type JobRunner = (dir: string, command: HeldCommand) => Promise<ExecResult | undefined>;

type AsItShouldBe = { readonly kind: "as-it-should-be" };

type NotTold = {
  readonly kind: "not-told";
  readonly why: "never-started" | "out-of-time" | "no-result";
  readonly said: string;
};

export type OutcomeOfWork = AsItShouldBe | { readonly kind: "refused"; readonly said: string } | NotTold;

export type KeyThatOpensFence = "readablePaths" | "writablePaths" | "localPorts";

export type OutcomeOfFence =
  | AsItShouldBe
  | { readonly kind: "got-through" }
  | { readonly kind: "opened-by-policy"; readonly key: KeyThatOpensFence }
  | NotTold;

export type EndingOfCommand = {
  readonly output: string;
  readonly ended: { readonly kind: "by-itself"; readonly exitCode: number | null } | NotTold;
};

function cutToEndOfOutput(output: string): string {
  return output.slice(-TOLD_END_OF_OUTPUT_CHARS);
}

function tellHowCommandEnded(result: ExecResult | undefined, output: string): EndingOfCommand["ended"] {
  const said = cutToEndOfOutput(output);
  if (result === undefined) return { kind: "not-told", why: "no-result", said };
  if (result.startError !== undefined)
    return { kind: "not-told", why: "never-started", said: result.startError };
  if (result.timedOut) return { kind: "not-told", why: "out-of-time", said };
  return { kind: "by-itself", exitCode: result.exitCode };
}

function readOutputOfJob(dir: string): string {
  const file = join(dir, OUTPUT_FILE);
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

export async function waitForEndingOfCommand(
  runJob: JobRunner,
  dir: string,
  command: HeldCommand,
): Promise<EndingOfCommand> {
  try {
    const result = await runJob(dir, command);
    const output = readOutputOfJob(dir);
    return { output, ended: tellHowCommandEnded(result, output) };
  } catch (error) {
    const ended = { kind: "not-told", why: "no-result", said: saidBy(error) } as const;
    return { output: readOutputOfJob(dir), ended };
  }
}

function hasLine(output: string, line: string): boolean {
  return output.split("\n").includes(line);
}

export function judgeWork({ output, ended }: EndingOfCommand, expectedLine: string): OutcomeOfWork {
  if (ended.kind !== "by-itself") return ended;
  return ended.exitCode === 0 && hasLine(output, expectedLine)
    ? { kind: "as-it-should-be" }
    : { kind: "refused", said: cutToEndOfOutput(output) };
}

export function judgeFence({ output, ended }: EndingOfCommand, gotThrough: boolean): OutcomeOfFence {
  if (gotThrough) return { kind: "got-through" };
  if (ended.kind !== "by-itself") return ended;
  return hasLine(output, LINE_OF_STARTED_COMMAND)
    ? { kind: "as-it-should-be" }
    : { kind: "not-told", why: "never-started", said: cutToEndOfOutput(output) };
}
