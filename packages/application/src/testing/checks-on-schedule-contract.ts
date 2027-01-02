import { InstantSchema, MS_PER_DAY, MS_PER_SECOND } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { MakeChecks } from "./checks-under-test.ts";
import type { RanOnSchedule } from "./scheduled-checks.ts";

const since = InstantSchema.parse(Date.parse("2026-12-21T07:00:00.000Z"));
const until = InstantSchema.parse(Date.parse("2026-12-28T07:00:00.000Z"));

export function describeChecksOnSchedule(name: string, make: MakeChecks): void {
  const listed = async (names: readonly string[], runs: readonly RanOnSchedule[]) => {
    const { checks, project, ranOnSchedule, startedOver } = await make();
    await ranOnSchedule(runs);
    const told = await checks.listScheduledChecks(project, { names, since, until });
    expect(await checks.listScheduledChecks(project, { names, since, until })).toEqual(told);
    expect((await startedOver?.()) ?? 0).toBe(0);
    return told;
  };

  describe(`${name}, asked about the checks that run on a schedule`, () => {
    it.each([
      ["ended-well", { kind: "passed" }],
      ["refused", { kind: "refused" }],
      ["cancelled", { kind: "did_not_run", why: "cancelled" }],
      ["without-machine", { kind: "did_not_run", why: "no_machine" }],
      ["waits-for-machine", { kind: "did_not_run", why: "no_machine" }],
      ["runs-still", { kind: "not_ended" }],
      ["skipped", { kind: "not_found" }],
    ] as const)("tell of one that %s: %o, and start nothing", async (kind, told) => {
      const run = { name: "audit", kind, startedAt: since + MS_PER_DAY };
      expect(await listed(["audit"], [run])).toEqual([{ name: "audit", ...told }]);
    });

    it("tell of each that was named, in the order it was named, and of no other", async () => {
      const at = { startedAt: since + MS_PER_DAY };
      const runs: RanOnSchedule[] = [
        { name: "audit", kind: "ended-well", ...at },
        { name: "nightly", kind: "ended-well", ...at },
        { name: "whole tests", kind: "refused", ...at },
      ];
      expect(await listed(["whole tests", "gone", "audit"], runs)).toEqual([
        { kind: "refused", name: "whole tests" },
        { kind: "not_found", name: "gone" },
        { kind: "passed", name: "audit" },
      ]);
    });

    it("tell of the newest run that ended, and of one that goes on only when none ended", async () => {
      const on = (day: number, name: string, kind: RanOnSchedule["kind"]): RanOnSchedule => ({
        name,
        kind,
        startedAt: since + day * MS_PER_DAY,
      });
      const runs = [
        on(1, "audit", "refused"),
        on(2, "audit", "ended-well"),
        on(3, "audit", "runs-still"),
        on(4, "audit", "skipped"),
        on(1, "nightly", "ended-well"),
        on(2, "nightly", "without-machine"),
        on(5, "sweep", "runs-still"),
        on(6, "sweep", "waits-for-machine"),
      ];
      expect(await listed(["audit", "nightly", "sweep"], runs)).toEqual([
        { kind: "passed", name: "audit" },
        { kind: "did_not_run", name: "nightly", why: "no_machine" },
        { kind: "did_not_run", name: "sweep", why: "no_machine" },
      ]);
    });

    it("leave out a run of before the days that were asked about, or of after them", async () => {
      const runs: RanOnSchedule[] = [
        { name: "before", kind: "ended-well", startedAt: since - MS_PER_SECOND },
        { name: "first", kind: "ended-well", startedAt: since },
        { name: "last", kind: "ended-well", startedAt: until },
        { name: "after", kind: "ended-well", startedAt: until + MS_PER_SECOND },
      ];
      expect((await listed(["before", "first", "last", "after"], runs)).map(({ kind }) => kind)).toEqual([
        "not_found",
        "passed",
        "passed",
        "not_found",
      ]);
    });
  });
}
