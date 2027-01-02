import { describe, expect, it } from "vitest";
import { WaitGivenUp } from "../agent/closing.ts";
import type { JobsOfCommit } from "../gates/remote-checks.ts";
import { failureOf, type MakeChecks, refusalOf, WHY } from "./checks-under-test.ts";

const RERUNS_WHEN_LEFT_OUT = 2;

export const callEveryWaitingJobStuck = (jobs: JobsOfCommit): readonly string[] =>
  jobs.kind === "job_waits" ? jobs.waiting.map(({ id }) => id) : [];

export function describeStuckJobs(name: string, make: MakeChecks): void {
  describe(`${name}, when whoever asks tells which waiting jobs are stuck`, () => {
    it("pass when the new run of a stuck job ends well, and start nothing more over when asked again", async () => {
      const { checks, project, commit, startedOver } = await make();
      const sent = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "ends-well-when-run-again", name: "verify" },
      ]);
      const ask = () => checks.judge(project, sent, undefined, undefined, callEveryWaitingJobStuck);
      expect(await ask()).toEqual({ kind: "passed" });
      expect(await checks.readJobsOfCommit(project, sent)).toStrictEqual({
        kind: "no_job_waits",
        running: 0,
      });
      expect(await ask()).toEqual({ kind: "passed" });
      if (startedOver) expect(await startedOver()).toBe(1);
    });

    it("tell at each reading what the jobs do, in the words of the question about them, and run one again only once it is called stuck", async () => {
      const { checks, project, commit, startedOver } = await make();
      const sent = await commit([{ kind: "ends-well-when-run-again", name: "verify" }]);
      const before = await checks.readJobsOfCommit(project, sent);
      const told: JobsOfCommit[] = [];
      const startedOverBefore: (number | undefined)[] = [];
      const callStuckAtThirdReading = async (jobs: JobsOfCommit) => {
        told.push(jobs);
        startedOverBefore.push(await startedOver?.());
        return told.length < 3 ? [] : callEveryWaitingJobStuck(jobs);
      };
      const outcome = await checks.judge(project, sent, undefined, undefined, callStuckAtThirdReading);
      expect(outcome).toEqual({ kind: "passed" });
      expect(told.slice(0, 3)).toStrictEqual([before, before, before]);
      expect(told.at(-1)).toStrictEqual({ kind: "no_job_waits", running: 0 });
      if (startedOver) expect(startedOverBefore.slice(0, 3)).toEqual([0, 0, 0]);
    });

    it("run again no job that is never called stuck, and fail as for a check that was never started", async () => {
      const { checks, project, commit, startedOver } = await make();
      const sent = await commit([{ kind: "ends-well-when-run-again", name: "verify" }]);
      const said = await failureOf(checks.judge(project, sent, undefined, undefined, () => []));
      expect(said).toContain(`The checks at the remote did not judge the commit ${sent}`);
      expect(said).toContain("verify");
      expect(said).not.toContain("stuck");
      expect(said).toBe(await failureOf(checks.judge(project, sent)));
      if (startedOver) expect(await startedOver()).toBe(0);
    });

    it("fail by its name, and refuse nothing, when a stuck job has no run left, and say the same when asked again", async () => {
      const { checks, project, commit, startedOver } = await make();
      const sent = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "never-starts", name: "verify" },
      ]);
      const ask = () =>
        failureOf(checks.judge(project, sent, undefined, undefined, callEveryWaitingJobStuck));
      const said = await ask();
      expect(said).toContain(`The checks at the remote did not judge the commit ${sent}`);
      expect(said).toContain("the check verify was stuck");
      expect(await ask()).toBe(said);
      if (startedOver) expect(await startedOver()).toBe(RERUNS_WHEN_LEFT_OUT);
    });

    it("refuse the work by the check that refused it, beside a stuck job with no run left", async () => {
      const { checks, project, commit } = await make();
      const sent = await commit([
        { kind: "never-starts", name: "audit" },
        { kind: "refused", name: "verify", why: WHY },
      ]);
      const judging = checks.judge(project, sent, undefined, undefined, callEveryWaitingJobStuck);
      const { gate, detail } = refusalOf(await judging);
      expect(gate).toBe("verify");
      expect(detail).toContain(WHY);
      expect(detail.split("\n").at(-1)).toBe("These checks had not ended: audit.");
    });

    it("run each of two stuck jobs again, and pass when both new runs end well", async () => {
      const { checks, project, commit, startedOver } = await make();
      const sent = await commit([
        { kind: "ends-well-when-run-again", name: "verify" },
        { kind: "ends-well-when-run-again", name: "audit" },
      ]);
      const judging = checks.judge(project, sent, undefined, undefined, callEveryWaitingJobStuck);
      expect(await judging).toEqual({ kind: "passed" });
      if (startedOver) expect(await startedOver()).toBe(2);
    });

    it("run a stuck job again when whoever waits has to look first, and says that the wait goes on", async () => {
      const { checks, project, commit, startedOver } = await make();
      const sent = await commit([{ kind: "ends-well-when-run-again", name: "verify" }]);
      const stillWaits = async () => false;
      const judging = checks.judge(project, sent, stillWaits, undefined, callEveryWaitingJobStuck);
      expect(await judging).toEqual({ kind: "passed" });
      if (startedOver) expect(await startedOver()).toBe(1);
    });

    it("run nothing again once the wait was given up, and throw as it is what the question throws for it", async () => {
      const { checks, project, commit, startedOver } = await make();
      const sent = await commit([{ kind: "ends-well-when-run-again", name: "verify" }]);
      const givenUp = () => true;
      const said = await failureOf(checks.judge(project, sent, givenUp, undefined, callEveryWaitingJobStuck));
      expect(said).toContain(`The checks at the remote did not judge the commit ${sent}`);

      const thrown = new WaitGivenUp();
      const throwGivenUp = () => Promise.reject(thrown);
      await expect(checks.judge(project, sent, undefined, undefined, throwGivenUp)).rejects.toBe(thrown);
      if (startedOver) expect(await startedOver()).toBe(0);
    });
  });
}
