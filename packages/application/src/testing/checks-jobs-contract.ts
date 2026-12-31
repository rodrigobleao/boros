import { describe, expect, it } from "vitest";
import type { RanCheck } from "./checks.ts";
import { type MakeChecks, WHY } from "./checks-under-test.ts";

const JOBS_THAT_DO_NOT_WAIT: readonly RanCheck[] = [
  { kind: "ended-well", name: "lint" },
  { kind: "refused", name: "verify", why: WHY },
  { kind: "not-judged", name: "audit" },
  { kind: "never-ends", name: "mutation" },
];

export function describeJobsOfCommit(name: string, make: MakeChecks): void {
  describe(`${name}, asked what the jobs of a commit do now`, () => {
    it.each<{ answer: string; does: string; listed: readonly RanCheck[] }>([
      { answer: "not_listed", does: "no job is listed yet", listed: [] },
      {
        answer: "job_waits",
        does: "one job waits for a machine beside others that do not",
        listed: [...JOBS_THAT_DO_NOT_WAIT, { kind: "never-starts", name: "build" }],
      },
      { answer: "no_job_waits", does: "every listed job runs or ended", listed: JOBS_THAT_DO_NOT_WAIT },
    ])(
      "answer $answer when $does, and the same when asked again, and start nothing over",
      async ({ answer, listed }) => {
        const { checks, project, commit, startedOver } = await make();
        const sent = await commit(listed);
        expect(await checks.readJobsOfCommit(project, sent)).toStrictEqual({ kind: answer });
        expect(await checks.readJobsOfCommit(project, sent)).toStrictEqual({ kind: answer });
        if (startedOver) expect(await startedOver()).toBe(0);
      },
    );

    it("answer what the jobs do at that moment: one that waited and was started since waits no more", async () => {
      const { checks, project, commit } = await make();
      const sent = await commit([{ kind: "starts-late", name: "verify" }]);
      expect(await checks.readJobsOfCommit(project, sent)).toStrictEqual({ kind: "job_waits" });
      await checks.judge(project, sent);
      expect(await checks.readJobsOfCommit(project, sent)).toStrictEqual({ kind: "no_job_waits" });
    });

    it("answer of each commit what its own jobs do", async () => {
      const { checks, project, commit } = await make();
      const waiting = await commit([{ kind: "never-starts", name: "verify" }]);
      const ended = await commit([{ kind: "ended-well", name: "verify" }]);
      expect(await checks.readJobsOfCommit(project, ended)).toStrictEqual({ kind: "no_job_waits" });
      expect(await checks.readJobsOfCommit(project, waiting)).toStrictEqual({ kind: "job_waits" });
    });
  });
}
