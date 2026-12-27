import { describe, expect, it } from "vitest";
import { failureOf, type MakeChecks, refusalOf, WHY } from "./checks-under-test.ts";

export function describeChecksStartedLate(name: string, make: MakeChecks): void {
  describe(`${name}, when the remote starts one late or never`, () => {
    it("pass when a check started only after longer than the time that the project gives it to end, and then ended within that time", async () => {
      const { checks, project, commit } = await make();
      const late = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "starts-late", name: "verify" },
      ]);
      expect(await checks.judge(project, late)).toEqual({ kind: "passed" });
    });

    it("fail, name the check and refuse nothing, when a check was never started, and say the same when asked again", async () => {
      const { checks, project, commit, startedOver } = await make();
      const queued = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "never-starts", name: "verify" },
      ]);
      const said = await failureOf(checks.judge(project, queued));
      expect(said).toContain(`The checks at the remote did not judge the commit ${queued}`);
      expect(said).toContain("verify");
      expect(await failureOf(checks.judge(project, queued))).toBe(said);
      if (startedOver) expect(await startedOver()).toBe(0);
    });

    it("refuse the work by the check that refused it, and name last the one that was never started", async () => {
      const { checks, project, commit } = await make();
      const refused = await commit([
        { kind: "never-starts", name: "audit" },
        { kind: "refused", name: "verify", why: WHY },
      ]);
      const { gate, detail } = refusalOf(await checks.judge(project, refused));
      expect(gate).toBe("verify");
      expect(detail).toContain(WHY);
      expect(detail.split("\n").at(-1)).toBe("These checks had not ended: audit.");
    });

    it("refuse by its name a check that does not end in time, beside one that was never started", async () => {
      const { checks, project, commit } = await make();
      const slow = await commit([
        { kind: "never-starts", name: "audit" },
        { kind: "never-ends", name: "verify" },
      ]);
      const { gate, detail } = refusalOf(await checks.judge(project, slow));
      expect(gate).toBe("verify");
      expect(detail).not.toContain("audit");
    });

    it("name the check that was never started, and not one that was ended before it judged the work", async () => {
      const { checks, project, commit } = await make();
      const unjudged = await commit([
        { kind: "not-judged", name: "audit" },
        { kind: "never-starts", name: "verify" },
      ]);
      const said = await failureOf(checks.judge(project, unjudged));
      expect(said).toContain(`The checks at the remote did not judge the commit ${unjudged}`);
      expect(said).toContain("verify");
      expect(said).not.toContain("audit");
    });
  });
}
