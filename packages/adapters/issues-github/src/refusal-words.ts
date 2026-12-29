import type { RefusingCheck } from "@boros/application";
import type { Run } from "./check-runs.ts";
import type { LogOfCheck } from "./log-tail.ts";

export type RunWithLog = { readonly run: Run; readonly log: LogOfCheck };

export function whereOf(run: Run): string {
  return run.html_url ? ` ${run.html_url}` : "";
}

export function tellRefusingRun({ run, log }: RunWithLog): RefusingCheck {
  const ended = `The check ${run.name} at the remote ended as ${run.conclusion}.${whereOf(run)}`;
  const printed = log.kind === "read" ? log.tail : "";
  const heading = printed === "" ? ended : `${ended}\nThe end of what it printed:`;
  return { name: run.name, heading, printed };
}

export function nameChecksNotEndedWell(runs: readonly Run[]): string[] {
  if (runs.length === 0) return [];
  const named = runs.map((run) => `${run.name} (${run.conclusion})`).join(", ");
  return [`These checks did not end well either: ${named}.`];
}

export function nameUnendedChecks(unended: readonly Run[], minutes: number): string[] {
  if (unended.length === 0) return [];
  const names = unended.map((run) => run.name).join(", ");
  return [`These checks did not end in ${minutes} minutes: ${names}.`];
}

export function nameOtherUnendedChecks(others: readonly Run[]): string[] {
  if (others.length === 0) return [];
  return [`These checks had not ended: ${others.map((run) => run.name).join(", ")}.`];
}
