import { GateNameSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { describeStandingOfRemoteChecks } from "./checks-standing-contract.ts";
import {
  type ChecksUnderTest,
  failureOf,
  LONG_NAME,
  LONG_NAME_GATE,
  refusalOf,
  WHY,
} from "./checks-under-test.ts";

export type { ChecksUnderTest } from "./checks-under-test.ts";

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

    it("fail, and refuse nothing, for a commit that no check was started for: nothing judged it", async () => {
      const { checks, project, commit } = await make();
      const unjudged = await commit([]);
      expect(await failureOf(checks.judge(project, unjudged))).toContain(
        `The checks at the remote did not judge the commit ${unjudged}`,
      );
    });

    it("fail, and refuse nothing, when a check was ended before it judged the work", async () => {
      const { checks, project, commit } = await make();
      const dropped = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "not-judged", name: "verify" },
      ]);
      const said = await failureOf(checks.judge(project, dropped));
      expect(said).toContain(`The checks at the remote did not judge the commit ${dropped}`);
      expect(said).toContain("verify");
    });

    it("name the check that refused the work, and not one that did not judge it", async () => {
      const { checks, project, commit } = await make();
      const refused = await commit([
        { kind: "not-judged", name: "audit" },
        { kind: "refused", name: "verify", why: WHY },
      ]);
      const { gate, detail } = refusalOf(await checks.judge(project, refused));
      expect(gate).toBe("verify");
      expect(detail).toContain(WHY);
    });

    it("fail the same when asked again about a commit that was not judged, and start nothing more over", async () => {
      const { checks, project, commit, startedOver } = await make();
      const dropped = await commit([{ kind: "not-judged", name: "verify" }]);
      const said = await failureOf(checks.judge(project, dropped));
      expect(said).toContain("did not judge");
      // Whatever the first question had run again, the second one finds it done and asks for no more.
      const before = await startedOver?.();
      expect(await failureOf(checks.judge(project, dropped))).toBe(said);
      expect(await startedOver?.()).toBe(before);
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

    it("refuse under the start of its name, and say the name whole, a check whose name no gate name holds", async () => {
      // The log of a stream holds no longer name: one that was written there could never be read again.
      const { checks, project, commit } = await make();
      const refused = await commit([{ kind: "refused", name: LONG_NAME, why: WHY }]);
      const endless = await commit([{ kind: "never-ends", name: LONG_NAME }]);
      for (const judged of [refused, endless]) {
        const { gate, detail } = refusalOf(await checks.judge(project, judged));
        expect(gate).toBe(LONG_NAME_GATE);
        expect(GateNameSchema.safeParse(gate).success).toBe(true);
        expect(detail).toContain(LONG_NAME);
      }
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
  describeStandingOfRemoteChecks(name, make);
}
