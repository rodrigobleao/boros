import { describe, expect, it } from "vitest";
import type { CommitStanding } from "../remote-checks.ts";
import {
  type ChecksUnderTest,
  GATE_NAME_OF_MATRIX_JOB_WRITTEN_OUT,
  gateAndDetailOfRefusal,
  MATRIX_JOB_NAME_LONGER_THAN_GATE_NAMES,
  REFUSAL_AS_A_CHECK_PRINTS_IT,
} from "./checks-under-test.ts";

export function describeStandingOfRemoteChecks(
  name: string,
  make: () => ChecksUnderTest | Promise<ChecksUnderTest>,
): void {
  describe(`${name}, asked how the checks of a commit stand now`, () => {
    it("say passed when every check ended well", async () => {
      const { checks, project, commit } = await make();
      const done = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "ended-well", name: "verify" },
      ]);
      expect(await checks.standing(project, done)).toEqual({ kind: "passed" });
    });

    it("say refused, with the first by name of the checks that refused the work and its one run", async () => {
      const { checks, project, commit } = await make();
      const refused = await commit([
        { kind: "refused", name: "verify", why: REFUSAL_AS_A_CHECK_PRINTS_IT },
        { kind: "ended-well", name: "lint" },
        { kind: "refused", name: "mutation", why: REFUSAL_AS_A_CHECK_PRINTS_IT },
      ]);
      expect(await checks.standing(project, refused)).toEqual({
        kind: "refused",
        check: "mutation",
        runs: 1,
      });
    });

    it("say unfinished while a check did not end, among checks that ended well", async () => {
      const { checks, project, commit } = await make();
      const slow = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "never-ends", name: "verify" },
      ]);
      expect(await checks.standing(project, slow)).toEqual({ kind: "unfinished" });
    });

    it("say none for a commit that no check was started for", async () => {
      const { checks, project, commit } = await make();
      expect(await checks.standing(project, await commit([]))).toEqual({ kind: "none" });
    });

    it("say unfinished, and neither passed nor refused, when a run did not judge the work", async () => {
      const { checks, project, commit } = await make();
      const dropped = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "not-judged", name: "verify" },
      ]);
      const passedBefore = await commit([
        { kind: "ended-well", name: "verify" },
        { kind: "not-judged", name: "verify" },
      ]);
      const refusedBefore = await commit([
        { kind: "refused", name: "verify", why: REFUSAL_AS_A_CHECK_PRINTS_IT },
        { kind: "not-judged", name: "verify" },
      ]);
      expect(await checks.standing(project, dropped)).toEqual({ kind: "unfinished" });
      expect(await checks.standing(project, passedBefore)).toEqual({ kind: "unfinished" });
      expect(await checks.standing(project, refusedBefore)).toEqual({ kind: "unfinished" });
    });

    it("say refused beside a check that never ends and one that was not judged", async () => {
      const { checks, project, commit } = await make();
      const refused = await commit([
        { kind: "never-ends", name: "audit" },
        { kind: "not-judged", name: "lint" },
        { kind: "refused", name: "verify", why: REFUSAL_AS_A_CHECK_PRINTS_IT },
      ]);
      expect(await checks.standing(project, refused)).toEqual({ kind: "refused", check: "verify", runs: 1 });
    });

    it("count two refusing runs of one check, and no run that passed, did not judge or is of another check", async () => {
      const { checks, project, commit } = await make();
      const twice = await commit([
        { kind: "refused", name: "verify", why: REFUSAL_AS_A_CHECK_PRINTS_IT },
        { kind: "refused", name: "verify", why: REFUSAL_AS_A_CHECK_PRINTS_IT },
      ]);
      const amongOthers = await commit([
        { kind: "refused", name: "verify", why: REFUSAL_AS_A_CHECK_PRINTS_IT },
        { kind: "ended-well", name: "verify" },
        { kind: "not-judged", name: "verify" },
        { kind: "refused", name: "zip", why: REFUSAL_AS_A_CHECK_PRINTS_IT },
        { kind: "refused", name: "verify", why: REFUSAL_AS_A_CHECK_PRINTS_IT },
      ]);
      const refusedTwice = { kind: "refused", check: "verify", runs: 2 };
      expect(await checks.standing(project, twice)).toEqual(refusedTwice);
      expect(await checks.standing(project, amongOthers)).toEqual(refusedTwice);
    });

    it("say passed by the newest run when a check that refused the work ran again and ended well, where a judgement still goes by the refusal", async () => {
      const { checks, project, commit } = await make();
      const cured = await commit([
        { kind: "refused", name: "verify", why: REFUSAL_AS_A_CHECK_PRINTS_IT },
        { kind: "ended-well", name: "lint" },
        { kind: "ended-well", name: "verify" },
      ]);
      expect(await checks.standing(project, cured)).toEqual({ kind: "passed" });
      expect(gateAndDetailOfRefusal(await checks.judge(project, cured)).gate).toBe("verify");
    });

    it("say refused by the newest run when a check that passed ran again and refused the work, counting no run that passed", async () => {
      const { checks, project, commit } = await make();
      const broken = await commit([
        { kind: "ended-well", name: "verify" },
        { kind: "ended-well", name: "lint" },
        { kind: "refused", name: "verify", why: REFUSAL_AS_A_CHECK_PRINTS_IT },
      ]);
      expect(await checks.standing(project, broken)).toEqual({ kind: "refused", check: "verify", runs: 1 });
    });

    it("say passed, as a judgement does, when a check that was not judged ran again and ended well", async () => {
      const { checks, project, commit } = await make();
      const judgedAtLast = await commit([
        { kind: "not-judged", name: "verify" },
        { kind: "ended-well", name: "lint" },
        { kind: "ended-well", name: "verify" },
      ]);
      expect(await checks.standing(project, judgedAtLast)).toEqual({ kind: "passed" });
      expect(await checks.judge(project, judgedAtLast)).toEqual({ kind: "passed" });
    });

    it("name a check whose name no gate name holds the way a judgement names it", async () => {
      const { checks, project, commit } = await make();
      const refused = await commit([
        { kind: "refused", name: MATRIX_JOB_NAME_LONGER_THAN_GATE_NAMES, why: REFUSAL_AS_A_CHECK_PRINTS_IT },
      ]);
      expect(await checks.standing(project, refused)).toEqual({
        kind: "refused",
        check: GATE_NAME_OF_MATRIX_JOB_WRITTEN_OUT,
        runs: 1,
      });
      expect(gateAndDetailOfRefusal(await checks.judge(project, refused)).gate).toBe(
        GATE_NAME_OF_MATRIX_JOB_WRITTEN_OUT,
      );
    });

    it("answer the same when asked twice, whatever the answer, and start nothing over", async () => {
      const { checks, project, commit, startedOver } = await make();
      const commits = [
        await commit([{ kind: "ended-well", name: "verify" }]),
        await commit([{ kind: "refused", name: "verify", why: REFUSAL_AS_A_CHECK_PRINTS_IT }]),
        await commit([{ kind: "never-ends", name: "verify" }]),
        await commit([{ kind: "not-judged", name: "verify" }]),
        await commit([]),
      ];
      const standings = async () => {
        const said: CommitStanding[] = [];
        for (const each of commits) said.push(await checks.standing(project, each));
        return said;
      };
      const first = await standings();
      expect(first.map((each) => each.kind)).toEqual([
        "passed",
        "refused",
        "unfinished",
        "unfinished",
        "none",
      ]);
      expect(await standings()).toEqual(first);
      if (startedOver) expect(await startedOver()).toBe(0);
    });
  });
}
