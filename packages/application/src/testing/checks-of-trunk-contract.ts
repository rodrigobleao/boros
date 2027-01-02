import { describe, expect, it } from "vitest";
import { failureOf, type MakeChecks, refusalOf, WHY } from "./checks-under-test.ts";

export function describeChecksOfTrunk(name: string, make: MakeChecks): void {
  describe(`${name}, asked about a commit of the trunk`, () => {
    it("pass a trunk that stood on an earlier run, and name that run", async () => {
      const { checks, project, trunkThatStood, earlierRun } = await make();
      const stood = await trunkThatStood([{ kind: "ended-well", name: "lookup" }]);
      expect(await checks.judgeTrunk(project, stood)).toStrictEqual({ kind: "passed", standsOn: earlierRun });
    });

    it("pass a trunk whose checks ran, and name no earlier run", async () => {
      const { checks, project, trunkThatRan } = await make();
      const ran = await trunkThatRan([
        { kind: "ended-well", name: "lookup" },
        { kind: "ended-well", name: "verify" },
      ]);
      expect(await checks.judgeTrunk(project, ran)).toStrictEqual({ kind: "passed" });
    });

    it("refuse a trunk that stood on an earlier run, when a check of it refused", async () => {
      const { checks, project, trunkThatStood } = await make();
      const refused = await trunkThatStood([
        { kind: "ended-well", name: "lookup" },
        { kind: "refused", name: "verify", why: WHY },
      ]);
      const outcome = await checks.judgeTrunk(project, refused);
      const { gate, detail } = refusalOf(outcome);
      expect(gate).toBe("verify");
      expect(detail).toContain(WHY);
      expect(outcome).not.toHaveProperty("standsOn");
    });

    it("fail, and refuse nothing, for a trunk that no check was started for", async () => {
      const { checks, project, trunkThatRan } = await make();
      const unjudged = await trunkThatRan([]);
      expect(await failureOf(checks.judgeTrunk(project, unjudged))).toContain(
        `The checks at the remote did not judge the commit ${unjudged}`,
      );
    });

    it("answer the same when asked again about a trunk, and start nothing over", async () => {
      const { checks, project, trunkThatStood, trunkThatRan, startedOver } = await make();
      const passing = [{ kind: "ended-well", name: "verify" }] as const;
      const refusing = [{ kind: "refused", name: "verify", why: WHY }] as const;
      const trunks = [
        await trunkThatStood(passing),
        await trunkThatRan(passing),
        await trunkThatStood(refusing),
      ];
      const answers = [];
      for (const trunk of trunks) answers.push(await checks.judgeTrunk(project, trunk));
      expect(answers.map((answer) => answer.kind)).toEqual(["passed", "passed", "failed"]);
      for (const [index, trunk] of trunks.entries()) {
        expect(await checks.judgeTrunk(project, trunk)).toStrictEqual(answers[index]);
      }
      if (startedOver) expect(await startedOver()).toBe(0);
    });

    it("name no earlier run when asked about a candidate, whatever a trunk of the same commit stands on", async () => {
      const { checks, project, trunkThatStood } = await make();
      const stood = await trunkThatStood([{ kind: "ended-well", name: "lookup" }]);
      expect(await checks.judge(project, stood)).toStrictEqual({ kind: "passed" });
    });
  });
}
