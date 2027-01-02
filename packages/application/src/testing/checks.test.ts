import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { PROJECT_CHECKED_ONCE_WHOLE } from "./checked-projects.ts";
import { FakeChecks, type RanCheck } from "./checks.ts";
import { describeRemoteChecks } from "./checks-contract.ts";
import { TEST_PROJECT } from "./projects.ts";

const commitOf = (n: number) => CommitIdSchema.parse(n.toString(16).padStart(40, "0"));

describeRemoteChecks("the checks in memory", () => {
  const checks = new FakeChecks();
  const earlierRun = { address: "https://forge.test/shop/runs/41", number: 41 };
  const stood = new Set<CommitId>();
  checks.earlierRunOfTrunk = (commit) => (stood.has(commit) ? earlierRun : undefined);
  let made = 0;
  const commitWith = (ran: readonly RanCheck[]) => {
    made += 1;
    const commit = commitOf(made);
    checks.ran(commit, ran);
    return commit;
  };
  return {
    checks,
    project: PROJECT_CHECKED_ONCE_WHOLE,
    commit: commitWith,
    earlierRun,
    trunkThatRan: commitWith,
    ranOnSchedule: (runs) => void checks.scheduled.push(...runs),
    trunkThatStood: (ran) => {
      const commit = commitWith(ran);
      stood.add(commit);
      return commit;
    },
    failNextReadings: (readings) => checks.failNextReadings(readings),
    withholdWhatChecksPrinted: (isWithheld) => checks.withholdWhatChecksPrinted(isWithheld),
    startedOver: () => checks.ranAgain.length,
  };
});

describe("the checks in memory", () => {
  it("say why each of them refused, naming the check first by name that refused or that never ends", async () => {
    const checks = new FakeChecks();
    checks.ran(commitOf(2), [
      { kind: "never-ends", name: "audit" },
      { kind: "refused", name: "verify", why: "3 tests failed" },
      { kind: "refused", name: "mutation", why: "a line is not seen" },
    ]);
    checks.ran(commitOf(3), [
      { kind: "never-ends", name: "verify" },
      { kind: "ended-well", name: "lint" },
      { kind: "never-ends", name: "audit" },
    ]);
    checks.ran(commitOf(4), [
      { kind: "never-ends", name: "zip" },
      { kind: "refused", name: "verify", why: "3 tests failed" },
      { kind: "refuses-later", name: "mutation", why: "a line is not seen" },
      { kind: "never-ends", name: "audit" },
    ]);
    checks.ran(commitOf(5), [
      { kind: "never-starts", name: "zip" },
      { kind: "never-ends", name: "build" },
      { kind: "refused", name: "verify", why: "3 tests failed" },
      { kind: "never-starts", name: "audit" },
    ]);

    expect(await checks.judge(TEST_PROJECT, commitOf(5))).toEqual({
      kind: "failed",
      gate: "verify",
      detail:
        "The check verify refused the work:\n3 tests failed\nThese checks never ended: build.\nThese checks had not ended: audit, zip.",
    });
    expect(await checks.judge(TEST_PROJECT, commitOf(2))).toEqual({
      kind: "failed",
      gate: "mutation",
      detail:
        "The check mutation refused the work:\na line is not seen\nThe check verify refused the work:\n3 tests failed\nThese checks never ended: audit.",
    });
    expect(await checks.judge(TEST_PROJECT, commitOf(3))).toEqual({
      kind: "failed",
      gate: "audit",
      detail: "The check audit never ended.",
    });
    expect(await checks.judge(TEST_PROJECT, commitOf(4))).toEqual({
      kind: "failed",
      gate: "mutation",
      detail:
        "The check mutation refused the work:\na line is not seen\nThe check verify refused the work:\n3 tests failed\nThese checks never ended: audit, zip.",
    });
  });

  it("fail, in the words of the adapter, for a commit that nothing judged: no refusal comes of it", async () => {
    const checks = new FakeChecks();
    checks.ran(commitOf(1), []);
    checks.ran(commitOf(2), [
      { kind: "not-judged", name: "verify" },
      { kind: "ended-well", name: "lint" },
    ]);
    checks.ran(commitOf(3), [
      { kind: "not-judged", name: "audit" },
      { kind: "never-ends", name: "verify" },
    ]);
    checks.ran(commitOf(4), [
      { kind: "not-judged", name: "audit" },
      { kind: "never-starts", name: "zip" },
      { kind: "never-starts", name: "verify" },
    ]);

    await expect(checks.judge(TEST_PROJECT, commitOf(4))).rejects.toThrow(
      `The checks at the remote did not judge the commit ${commitOf(4)}: the check verify was never started.`,
    );
    await expect(checks.judge(TEST_PROJECT, commitOf(1))).rejects.toThrow(
      `The checks at the remote did not judge the commit ${commitOf(1)}: no check was started for it.`,
    );
    await expect(checks.judge(TEST_PROJECT, commitOf(2))).rejects.toThrow(
      `The checks at the remote did not judge the commit ${commitOf(2)}: the check verify was ended before it judged the work.`,
    );
    // A check that is still awaited comes first, as at a forge, which is asked for no new run meanwhile.
    expect(await checks.judge(TEST_PROJECT, commitOf(3))).toMatchObject({ kind: "failed", gate: "verify" });
  });

  it("say why one check refused with all that it printed, however long", async () => {
    const checks = new FakeChecks();
    const why = `${"x".repeat(6_000)}the end`;
    checks.ran(commitOf(1), [{ kind: "refused", name: "verify", why }]);

    expect(await checks.judge(TEST_PROJECT, commitOf(1))).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify refused the work:\n${why}`,
    });
  });

  it("say what a test tells them of a commit they were not told the checks of, and write down every question", async () => {
    const checks = new FakeChecks();
    checks.ran(commitOf(1), [{ kind: "refused", name: "verify", why: "3 tests failed" }]);
    checks.onChecks = () => ({ kind: "failed", gate: "lint", detail: "told" });

    expect(await checks.judge(TEST_PROJECT, commitOf(2))).toEqual({
      kind: "failed",
      gate: "lint",
      detail: "told",
    });
    expect(await checks.judge(TEST_PROJECT, commitOf(1))).toMatchObject({ gate: "verify" });
    expect(checks.judged).toEqual([commitOf(2), commitOf(1)]);
  });

  it("hold as many of the next questions as a test says, and answer them as they are by the time it lets them go", async () => {
    const checks = new FakeChecks();
    checks.holdNext(2);
    const answered: string[] = [];
    const ask = async (n: number) => {
      const { kind } = await checks.judge(TEST_PROJECT, commitOf(n));
      answered.push(`${n} ${kind}`);
    };
    const held = [ask(1), ask(2)];
    // Only the first two are held: this one is answered while they wait.
    await ask(3);
    expect(answered).toEqual(["3 passed"]);
    expect(checks.judged).toEqual([commitOf(1), commitOf(2), commitOf(3)]);

    checks.onChecks = () => ({ kind: "failed", gate: "verify", detail: "told late" });
    checks.letGo();
    await Promise.all(held);
    expect(answered).toEqual(["3 passed", "1 failed", "2 failed"]);
  });

  it("fail the question about a trunk whose check could not run, and give its answer about any other work", async () => {
    const checks = new FakeChecks();
    const outcome = { kind: "could_not_run", gate: "verify", detail: "ended by a signal" } as const;
    checks.onChecks = () => outcome;

    expect(await checks.judge(TEST_PROJECT, commitOf(1))).toEqual(outcome);
    await expect(checks.judgeTrunk(TEST_PROJECT, commitOf(1))).rejects.toThrow(
      `The checks at the remote did not judge the commit ${commitOf(1)}: ended by a signal`,
    );
  });

  it("hold nothing more once a test let the questions go, however many it had said", async () => {
    const checks = new FakeChecks();
    checks.holdNext(2);
    const held = checks.judge(TEST_PROJECT, commitOf(1));
    checks.letGo();
    expect(await held).toEqual({ kind: "passed" });
    expect(await checks.judge(TEST_PROJECT, commitOf(2))).toEqual({ kind: "passed" });
  });

  it("say that no job of a commit waits unless a test says otherwise, and write down every question", async () => {
    const checks = new FakeChecks();
    expect(await checks.readJobsOfCommit(TEST_PROJECT, commitOf(1))).toEqual({
      kind: "no_job_waits",
      running: 0,
    });
    expect(await checks.readJobsOfCommit(TEST_PROJECT, commitOf(2))).toEqual({
      kind: "no_job_waits",
      running: 0,
    });
    expect(checks.askedForJobs).toEqual([commitOf(1), commitOf(2)]);
    expect(checks.judged).toEqual([]);
  });

  it("say that a job which refuses later runs until the commit was judged, and ended from then on", async () => {
    const checks = new FakeChecks();
    checks.ran(commitOf(1), [{ kind: "refuses-later", name: "verify", why: "3 tests failed" }]);
    const ask = () => checks.readJobsOfCommit(TEST_PROJECT, commitOf(1));
    expect(await ask()).toEqual({ kind: "no_job_waits", running: 1 });
    await checks.judge(TEST_PROJECT, commitOf(1));
    expect(await ask()).toEqual({ kind: "no_job_waits", running: 0 });
  });

  it("give a job another id once the remote ran the checks of its commit again", async () => {
    const checks = new FakeChecks();
    const readWaitingIds = async () => {
      checks.ran(commitOf(1), [{ kind: "never-starts", name: "verify" }]);
      const jobs = await checks.readJobsOfCommit(TEST_PROJECT, commitOf(1));
      return jobs.kind === "job_waits" ? jobs.waiting.map(({ id }) => id) : [];
    };
    const [before, after] = [await readWaitingIds(), await readWaitingIds()];
    expect([before.length, after.length]).toEqual([1, 1]);
    expect(after).not.toEqual(before);
  });

  it("say what a test tells them that the jobs of each commit do, change it when told, and fail when told", async () => {
    const checks = new FakeChecks();
    const ask = (n: number) => checks.readJobsOfCommit(TEST_PROJECT, commitOf(n));
    checks.ran(commitOf(1), [{ kind: "ended-well", name: "verify" }]);
    checks.ran(commitOf(2), []);
    const waits = { kind: "job_waits", waiting: [{ id: "7", name: "verify" }], running: 2 } as const;
    checks.onJobs = (commit) => (commit === commitOf(1) ? waits : undefined);
    expect([await ask(1), await ask(2)]).toEqual([waits, { kind: "not_listed" }]);

    const noneWaits = { kind: "no_job_waits", running: 3 } as const;
    checks.onJobs = () => noneWaits;
    expect([await ask(1), await ask(2)]).toEqual([noneWaits, noneWaits]);

    checks.onJobs = () => {
      throw new Error("The forge is away.");
    };
    await expect(ask(1)).rejects.toThrow(new Error("The forge is away."));
  });
});
