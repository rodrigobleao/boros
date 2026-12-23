import type { CommitId, GateOutcome } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { ProjectConfig } from "../project.ts";
import type { RemoteChecks } from "../remote-checks.ts";
import type { RanCheck } from "./checks.ts";

export type ChecksUnderTest = {
  readonly checks: RemoteChecks;
  /** A project that names checks at its remote. */
  readonly project: ProjectConfig;
  /** A commit is taken to the remote, which runs these checks on it, or none. Answers the commit. */
  commit(checks: readonly RanCheck[]): CommitId | Promise<CommitId>;
  /** How many times anything was started again at the remote, where that can be told. */
  readonly startedOver?: () => number | Promise<number>;
};

/** The why of a refusal, the way a check would print it. */
const WHY = "3 tests failed in the cart";

/** The detail of a refusal, which only says something of a gate that refused. */
function refusalOf(outcome: GateOutcome): { gate: string; detail: string } {
  if (outcome.kind !== "failed") throw new Error("The checks did not refuse the work.");
  return { gate: outcome.gate, detail: outcome.detail };
}

/**
 * What all checks at a remote owe the application, whatever stands behind them. An adapter calls this
 * from its own tests, with a remote that needs no network.
 */
export function describeRemoteChecks(
  name: string,
  make: () => ChecksUnderTest | Promise<ChecksUnderTest>,
): void {
  describe(`${name}, as the checks at a remote`, () => {
    it("pass when every check ended well", async () => {
      const { checks, project, commit } = await make();
      const done = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "ended-well", name: "verify" },
        { kind: "ended-well", name: "mutation" },
      ]);
      expect(await checks.judge(project, done)).toEqual({ kind: "passed" });
    });

    it("refuse the work with the name of the check that refused it and what is known of why", async () => {
      const { checks, project, commit } = await make();
      const refused = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "refused", name: "verify", why: WHY },
      ]);
      const { gate, detail } = refusalOf(await checks.judge(project, refused));
      expect(gate).toBe("verify");
      expect(detail).toContain(WHY);
    });

    it("name the same check whichever order they are listed in, when several refused the work", async () => {
      // A use case marks a refusal certain by the name of its gate, so every side must name the same one.
      const { checks, project, commit } = await make();
      const refused = await commit([
        { kind: "refused", name: "verify", why: WHY },
        { kind: "ended-well", name: "lint" },
        { kind: "refused", name: "mutation", why: WHY },
      ]);
      expect(refusalOf(await checks.judge(project, refused)).gate).toBe("mutation");
    });

    it("refuse a commit that no check was started for, since nothing judged it", async () => {
      const { checks, project, commit } = await make();
      const unjudged = await commit([]);
      expect((await checks.judge(project, unjudged)).kind).toBe("failed");
    });

    it("answer the same when asked again about the same commit, and start nothing over", async () => {
      const { checks, project, commit, startedOver } = await make();
      const done = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "ended-well", name: "verify" },
      ]);
      const refused = await commit([
        { kind: "refused", name: "verify", why: WHY },
        { kind: "ended-well", name: "lint" },
      ]);

      const passing = await checks.judge(project, done);
      expect(await checks.judge(project, done)).toEqual(passing);
      const refusing = await checks.judge(project, refused);
      expect(refusing.kind).toBe("failed");
      expect(await checks.judge(project, refused)).toEqual(refusing);
      if (startedOver) expect(await startedOver()).toBe(0);
    });

    it("refuse by its name a check that does not end in time, among checks that ended well", async () => {
      const { checks, project, commit } = await make();
      const slow = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "never-ends", name: "verify" },
      ]);
      expect(refusalOf(await checks.judge(project, slow)).gate).toBe("verify");
    });
  });
}
