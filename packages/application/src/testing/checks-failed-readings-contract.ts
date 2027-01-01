import { describe, expect, it } from "vitest";
import type { RanCheck } from "./checks.ts";
import { failureOf, type MakeChecks, WHY } from "./checks-under-test.ts";

const A_FEW_READINGS = 5;
const ENDED_WELL: readonly RanCheck[] = [{ kind: "ended-well", name: "verify" }];
const REFUSED: readonly RanCheck[] = [
  { kind: "ended-well", name: "lint" },
  { kind: "refused", name: "verify", why: WHY },
];

export function describeChecksWhoseReadingsFail(name: string, make: MakeChecks): void {
  describe(`${name}, when the remote fails to say how they stand`, () => {
    it.each([
      { answer: "pass the work", ran: ENDED_WELL, told: { kind: "passed" } },
      { answer: "refuse the work", ran: REFUSED, told: { kind: "failed", gate: "verify" } },
    ])("$answer after a few failed readings, as a remote that never failed does", async ({ ran, told }) => {
      const { checks, project, commit, trunkThatRan, failNextReadings } = await make();
      const [work, trunk] = [await commit(ran), await trunkThatRan(ran)];
      const ofWork = await checks.judge(project, work);
      const ofTrunk = await checks.judgeTrunk(project, trunk);
      expect([ofWork, ofTrunk]).toMatchObject([told, told]);

      failNextReadings(A_FEW_READINGS);
      expect(await checks.judge(project, work)).toStrictEqual(ofWork);
      failNextReadings(A_FEW_READINGS);
      expect(await checks.judgeTrunk(project, trunk)).toStrictEqual(ofTrunk);
    });

    it("fail, refuse nothing and start nothing over, when the remote never answers, and answer once it is back", async () => {
      const { checks, project, commit, trunkThatRan, failNextReadings, startedOver } = await make();
      const [work, trunk] = [await commit(REFUSED), await trunkThatRan(REFUSED)];
      failNextReadings(Number.POSITIVE_INFINITY);
      expect(await failureOf(checks.judge(project, work))).toBeDefined();
      expect(await failureOf(checks.judgeTrunk(project, trunk))).toBeDefined();
      if (startedOver) expect(await startedOver()).toBe(0);

      failNextReadings(0);
      expect(await checks.judge(project, work)).toMatchObject({ kind: "failed", gate: "verify" });
    });

    it("fail to say what the jobs of a commit do at the first failed reading, and say it when asked again", async () => {
      const { checks, project, commit, failNextReadings } = await make();
      const sent = await commit(ENDED_WELL);
      failNextReadings(1);
      expect(await failureOf(checks.readJobsOfCommit(project, sent))).toBeDefined();
      expect(await checks.readJobsOfCommit(project, sent)).toStrictEqual({ kind: "no_job_waits" });
    });
  });
}
