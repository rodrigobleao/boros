import { describe, expect, it } from "vitest";
import { ForgeGaveNoAnswer } from "../gates/remote-checks.ts";
import type { RanCheck } from "./checks.ts";
import { type MakeChecks, WHY } from "./checks-under-test.ts";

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

    it("fail as a forge that gave no answer does, and start nothing over, when the remote never answers, and answer once it is back", async () => {
      const { checks, project, commit, trunkThatRan, failNextReadings, startedOver } = await make();
      const [work, trunk] = [await commit(REFUSED), await trunkThatRan(REFUSED)];
      failNextReadings(Number.POSITIVE_INFINITY);
      await expect(checks.judge(project, work)).rejects.toBeInstanceOf(ForgeGaveNoAnswer);
      await expect(checks.judgeTrunk(project, trunk)).rejects.toBeInstanceOf(ForgeGaveNoAnswer);
      if (startedOver) expect(await startedOver()).toBe(0);

      failNextReadings(0);
      expect(await checks.judge(project, work)).toMatchObject({ kind: "failed", gate: "verify" });
      expect(await checks.judgeTrunk(project, trunk)).toMatchObject({ kind: "failed", gate: "verify" });
    });

    it.each(["judge", "judgeTrunk"] as const)(
      "fail %s as a forge that gave no answer does, and start nothing over, while the remote withholds what a check printed, and tell then what they would have told",
      async (question) => {
        const { checks, project, trunkThatRan, withholdWhatChecksPrinted, startedOver } = await make();
        const [passed, refused] = [await trunkThatRan(ENDED_WELL), await trunkThatRan(REFUSED)];
        const ended = await trunkThatRan([{ kind: "not-judged", name: "verify" }]);
        const refusal = await checks[question](project, refused);
        withholdWhatChecksPrinted(true);
        for (const commit of [refused, ended, refused, ended])
          await expect(checks[question](project, commit)).rejects.toBeInstanceOf(ForgeGaveNoAnswer);
        expect(await checks[question](project, passed)).toMatchObject({ kind: "passed" });
        if (startedOver) expect(await startedOver()).toBe(0);

        withholdWhatChecksPrinted(false);
        expect(refusal).toMatchObject({ kind: "failed", gate: "verify" });
        expect(await checks[question](project, refused)).toStrictEqual(refusal);
        const failure: unknown = await checks[question](project, ended).catch((thrown: unknown) => thrown);
        expect(String(failure)).toContain("did not judge the commit");
        expect(failure).not.toBeInstanceOf(ForgeGaveNoAnswer);
      },
    );

    it("fail the same way to say what the jobs of a commit do, at the first failed reading, and say it when asked again", async () => {
      const { checks, project, commit, failNextReadings } = await make();
      const sent = await commit(ENDED_WELL);
      failNextReadings(1);
      await expect(checks.readJobsOfCommit(project, sent)).rejects.toBeInstanceOf(ForgeGaveNoAnswer);
      expect(await checks.readJobsOfCommit(project, sent)).toStrictEqual({
        kind: "no_job_waits",
        running: 0,
      });
    });
  });
}
