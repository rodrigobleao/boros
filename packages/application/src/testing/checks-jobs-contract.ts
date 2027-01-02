import { GateNameSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { JobsOfCommit } from "../gates/remote-checks.ts";
import type { RanCheck } from "./checks.ts";
import { type MakeChecks, WHY } from "./checks-under-test.ts";

const ENDED_JOBS: readonly RanCheck[] = [
  { kind: "ended-well", name: "lint" },
  { kind: "refused", name: "verify", why: WHY },
  { kind: "not-judged", name: "audit" },
];
const ONE_RUNNING_BESIDE_ENDED: readonly RanCheck[] = [
  ...ENDED_JOBS,
  { kind: "never-ends", name: "mutation" },
];
const TWO_RUNNING_BESIDE_ENDED: readonly RanCheck[] = [
  ...ONE_RUNNING_BESIDE_ENDED,
  { kind: "never-ends", name: "static" },
];

const NAME_NO_GATE_NAME_HOLDS = "build / test (ubuntu-latest, node 22, pnpm 9, postgres 16) / ".padEnd(
  200,
  "x",
);
const START_OF_THAT_NAME = "build / test (ubuntu-latest, node 22, pnpm 9, postgres [cut]";

function listWaitingJobs(jobs: JobsOfCommit) {
  if (jobs.kind !== "job_waits") throw new Error(`No job waits for a machine: the answer is ${jobs.kind}.`);
  return jobs.waiting;
}

const nameWaitingJobs = (jobs: JobsOfCommit) => listWaitingJobs(jobs).map(({ name }) => name);

export function describeJobsOfCommit(name: string, make: MakeChecks): void {
  describe(`${name}, asked what the jobs of a commit do now`, () => {
    it.each<{ does: string; listed: readonly RanCheck[]; answer: JobsOfCommit }>([
      { does: "no job is listed yet", listed: [], answer: { kind: "not_listed" } },
      { does: "every job ended", listed: ENDED_JOBS, answer: { kind: "no_job_waits", running: 0 } },
      {
        does: "two jobs run beside others that ended",
        listed: TWO_RUNNING_BESIDE_ENDED,
        answer: { kind: "no_job_waits", running: 2 },
      },
    ])(
      "answer $answer when $does, and the same when asked again, and start nothing over",
      async ({ listed, answer }) => {
        const { checks, project, commit, startedOver } = await make();
        const sent = await commit(listed);
        expect(await checks.readJobsOfCommit(project, sent)).toStrictEqual(answer);
        expect(await checks.readJobsOfCommit(project, sent)).toStrictEqual(answer);
        if (startedOver) expect(await startedOver()).toBe(0);
      },
    );

    it.each<{ does: string; beside: readonly RanCheck[]; waiting: readonly string[]; running: number }>([
      { does: "one waits and none runs", beside: ENDED_JOBS, waiting: ["build"], running: 0 },
      { does: "one waits and one runs", beside: ONE_RUNNING_BESIDE_ENDED, waiting: ["build"], running: 1 },
      {
        does: "two wait and two run",
        beside: TWO_RUNNING_BESIDE_ENDED,
        waiting: ["build", "docs"],
        running: 2,
      },
    ])(
      "name each job that waits and count those that run when $does, with the same ids when asked again, and start nothing over",
      async ({ beside, waiting, running }) => {
        const { checks, project, commit, startedOver } = await make();
        const waitingJobs = waiting.map((job): RanCheck => ({ kind: "never-starts", name: job }));
        const sent = await commit([...waitingJobs, ...beside]);
        const jobs = await checks.readJobsOfCommit(project, sent);
        expect(jobs).toMatchObject({ kind: "job_waits", running });
        expect(nameWaitingJobs(jobs).toSorted()).toEqual(waiting);
        expect(new Set(listWaitingJobs(jobs).map(({ id }) => id)).size).toBe(waiting.length);
        expect(await checks.readJobsOfCommit(project, sent)).toStrictEqual(jobs);
        if (startedOver) expect(await startedOver()).toBe(0);
      },
    );

    it("name a job that waits by the start of its name when no gate name holds it whole", async () => {
      const { checks, project, commit } = await make();
      const sent = await commit([{ kind: "never-starts", name: NAME_NO_GATE_NAME_HOLDS }]);
      const names = nameWaitingJobs(await checks.readJobsOfCommit(project, sent));
      expect(names).toEqual([START_OF_THAT_NAME]);
      expect(GateNameSchema.safeParse(names[0]).success).toBe(true);
    });

    it("answer what the jobs do at that moment: one that waited and was started since waits no more", async () => {
      const { checks, project, commit } = await make();
      const sent = await commit([{ kind: "starts-late", name: "verify" }]);
      expect(nameWaitingJobs(await checks.readJobsOfCommit(project, sent))).toEqual(["verify"]);
      await checks.judge(project, sent);
      expect(await checks.readJobsOfCommit(project, sent)).toStrictEqual({
        kind: "no_job_waits",
        running: 0,
      });
    });

    it("answer of each commit what its own jobs do, and give the jobs of two commits two ids", async () => {
      const { checks, project, commit } = await make();
      const one = await commit([{ kind: "never-starts", name: "verify" }]);
      const other = await commit([{ kind: "never-starts", name: "verify" }]);
      const ended = await commit([{ kind: "ended-well", name: "verify" }]);
      expect(await checks.readJobsOfCommit(project, ended)).toStrictEqual({
        kind: "no_job_waits",
        running: 0,
      });
      const [jobOfOne] = listWaitingJobs(await checks.readJobsOfCommit(project, one));
      const [jobOfOther] = listWaitingJobs(await checks.readJobsOfCommit(project, other));
      expect([jobOfOne.name, jobOfOther.name]).toEqual(["verify", "verify"]);
      expect(jobOfOne.id).not.toBe(jobOfOther.id);
    });
  });
}
