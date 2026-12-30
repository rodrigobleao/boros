import type { ScheduleAskedAbout, ScheduledCheck } from "../gates/scheduled-checks.ts";

export type RanOnSchedule = {
  readonly name: string;
  readonly startedAt: number;
  readonly kind:
    | "ended-well"
    | "refused"
    | "cancelled"
    | "without-machine"
    | "waits-for-machine"
    | "runs-still"
    | "skipped";
};

function tellScheduledRun({ kind, name }: RanOnSchedule): ScheduledCheck {
  switch (kind) {
    case "ended-well":
      return { kind: "passed", name };
    case "refused":
      return { kind: "refused", name };
    case "cancelled":
      return { kind: "did_not_run", name, why: "cancelled" };
    case "without-machine":
    case "waits-for-machine":
      return { kind: "did_not_run", name, why: "no_machine" };
    case "runs-still":
      return { kind: "not_ended", name };
    case "skipped":
      return { kind: "not_found", name };
  }
}

const HAS_NOT_ENDED: ReadonlySet<RanOnSchedule["kind"]> = new Set(["waits-for-machine", "runs-still"]);

export function tellScheduledChecks(
  runs: readonly RanOnSchedule[],
  { names, since, until }: ScheduleAskedAbout,
): ScheduledCheck[] {
  return names.map((name) => {
    const ofCheck = runs
      .filter((run) => run.name === name && run.kind !== "skipped")
      .filter(({ startedAt }) => startedAt >= since && startedAt <= until)
      .sort((one, other) => other.startedAt - one.startedAt);
    const run = ofCheck.find(({ kind }) => !HAS_NOT_ENDED.has(kind)) ?? ofCheck[0];
    return run === undefined ? { kind: "not_found", name } : tellScheduledRun(run);
  });
}
