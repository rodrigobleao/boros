import {
  clipTo,
  type ProjectConfig,
  type RefusalByChecks,
  shareDetailAmongRefusingChecks,
  tellUnnoticedChanges,
} from "@boros/application";
import { type GateOutcome, MAX_GATE_NAME_CHARS } from "@boros/kernel";
import type { Run } from "./check-runs.ts";
import { hasLogOfTimeLimit, type LogOfCheck } from "./log-tail.ts";
import { type RunWithLog, tellRefusingRun } from "./refusal-words.ts";

type Refusal = Extract<GateOutcome, { kind: "failed" }>;

type RestOfChecks = Pick<RefusalByChecks, "didEveryOtherCheckPass"> & {
  readonly asked: NonNullable<ProjectConfig["checks"]>;
  readonly closing: readonly string[];
};

export const CANCELLED_CONCLUSION = "cancelled";

export const NOT_JUDGED: ReadonlySet<string | null> = new Set([
  CANCELLED_CONCLUSION,
  "startup_failure",
  "stale",
]);

export const ENDED_FOR_TIME_CONCLUSION = "timed_out";

export function nameCheckAsGate({ name }: Pick<Run, "name">): string {
  // why: the log of a stream holds no longer name, and one written there could never be read again; held by "refuse under the start of its name, and say the name whole, a check whose name no gate name holds"
  return clipTo(name, MAX_GATE_NAME_CHARS);
}

export function isRunEndedForTime(run: Run, log: LogOfCheck, limitAnnotation?: string): boolean {
  if (run.conclusion === ENDED_FOR_TIME_CONCLUSION) return true;
  return NOT_JUDGED.has(run.conclusion) && (hasLogOfTimeLimit(log) || limitAnnotation !== undefined);
}

export function outcomeOfRefusingRuns(
  [first, ...others]: readonly [RunWithLog, ...RunWithLog[]],
  { asked, closing, didEveryOtherCheckPass }: RestOfChecks,
  limitAnnotation?: string,
): Refusal {
  const annotated = limitAnnotation === undefined ? [] : [`GitHub says of it: ${limitAnnotation}`];
  const refusing = [first, ...others];
  return {
    kind: "failed",
    gate: nameCheckAsGate(first.run),
    detail: shareDetailAmongRefusingChecks(refusing.map(tellRefusingRun), [...annotated, ...closing]),
    ...(isRunEndedForTime(first.run, first.log, limitAnnotation) ? { certain: false } : {}),
    ...tellUnnoticedChanges(asked, {
      refusing: refusing.map(({ run, log }) => ({
        name: run.name,
        printedLists: log.kind === "read" ? log.refusedLists : "",
      })),
      didEveryOtherCheckPass,
    }),
  };
}

export function outcomeOfEndlessCheck(
  { name }: Pick<Run, "name">,
  { asked, closing, didEveryOtherCheckPass }: RestOfChecks,
): Refusal {
  const told = `The check ${name} at the remote did not end in ${asked.timeoutMinutes} minutes.`;
  return {
    kind: "failed",
    gate: nameCheckAsGate({ name }),
    detail: [told, ...closing].join("\n"),
    ...tellUnnoticedChanges(asked, { refusing: [{ name, printedLists: "" }], didEveryOtherCheckPass }),
  };
}
