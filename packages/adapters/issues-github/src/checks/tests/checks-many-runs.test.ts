import { afterEach, describe, expect, it } from "vitest";
import { COMMIT, checksOf, logAt, rerunOf, run, startedAfter } from "../../testing/judging.ts";
import { REPOSITORY, stages } from "../../testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

const SEEN = (id: number) => `https://github.com/${REPOSITORY}/runs/${id}`;
const NOT_JUDGED = `The checks at the remote did not judge the commit ${COMMIT}:`;

const passed = (name: string, id: number) => run(name, "completed", "success", id);
const failed = (name: string, id: number) => run(name, "completed", "failure", id);
const skipped = (name: string, id: number) => run(name, "completed", "skipped", id);
const cancelled = (name: string, id: number) => run(name, "completed", "cancelled", id);
const running = (name: string, id: number) => run(name, "in_progress", null, id);

const refusalWithoutLog = (name: string, id: number) => ({
  kind: "failed",
  gate: name,
  detail: `The check ${name} at the remote ended as failure. ${SEEN(id)}`,
});

describe("a check that GitHub ran more than once on a commit", () => {
  it("refuses the work when the run of a push failed, though the run of its pull request skipped the same job", async () => {
    const push = [passed("verify", 3), failed("mutation", 4)];
    const pull = [passed("verify", 8), skipped("mutation", 9)];
    const { checks, project } = checksOf(await stage.open(), [[...push, ...pull]]);
    expect(await checks.judge(project, COMMIT)).toEqual(refusalWithoutLog("mutation", 4));
  });

  it("passes when every run of it was skipped", async () => {
    const { checks, project } = checksOf(await stage.open(), [[passed("verify", 3), skipped("mutation", 9)]]);
    expect(await checks.judge(project, COMMIT)).toEqual({ kind: "passed" });
  });

  it("passes when a run of it ended well and a later run of the same check was skipped", async () => {
    const { checks, project } = checksOf(await stage.open(), [
      [passed("mutation", 3), skipped("mutation", 9)],
    ]);
    expect(await checks.judge(project, COMMIT)).toEqual({ kind: "passed" });
  });

  it("refuses the work when a run of it failed, though it ran again on the same commit and passed: an honest run again makes a new commit", async () => {
    const again = [failed("verify", 3), passed("verify", 9)];
    const one = checksOf(await stage.open(), [again]);
    expect(await one.checks.judge(one.project, COMMIT)).toEqual(refusalWithoutLog("verify", 3));
    const other = checksOf(await stage.open(), [[...again].reverse()]);
    expect(await other.checks.judge(other.project, COMMIT)).toEqual(refusalWithoutLog("verify", 3));
  });

  it("refuses the work at once when a run of it failed, though another run of it has not ended", async () => {
    const { checks, project, waits } = checksOf(await stage.open(), [
      [failed("verify", 3), running("verify", 9)],
    ]);
    expect(await checks.judge(project, COMMIT)).toEqual(refusalWithoutLog("verify", 3));
    expect(waits).toEqual([]);
  });

  it.each([
    ["skipped", skipped("mutation", 9)],
    ["ended well", passed("mutation", 9)],
  ] as const)(
    "waits for a run of it that has not ended and may still refuse the work, though another run of it %s",
    async (_how, other) => {
      const { checks, project, waits } = checksOf(await stage.open(), [
        [running("mutation", 4), other],
        [failed("mutation", 4), other],
      ]);
      expect(await checks.judge(project, COMMIT)).toEqual(refusalWithoutLog("mutation", 4));
      expect(waits).toEqual([15_000]);
    },
  );

  it("refuses the work when one run of it is past its time since its start, though a newer one was not started", async () => {
    const { checks, project, waits } = checksOf(await stage.open(), [
      [startedAfter(-10, running("verify", 4)), run("verify", "queued", null, 9)],
    ]);
    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "verify",
      detail: "The check verify at the remote did not end in 10 minutes.",
    });
    expect(waits).toEqual([]);
  });

  it("is answered by the newest of the runs that refused the work, in whatever order GitHub lists them", async () => {
    const both = [failed("verify", 3), failed("verify", 9)];
    const logs = { ...logAt(3, "the first run\n"), ...logAt(9, "the run again\n") };
    const printed = `The check verify at the remote ended as failure. ${SEEN(9)}\nThe end of what it printed:\nthe run again\n`;
    const one = checksOf(await stage.open(), [both], logs);
    expect(await one.checks.judge(one.project, COMMIT)).toEqual({
      kind: "failed",
      gate: "verify",
      detail: printed,
    });
    const other = checksOf(await stage.open(), [[...both].reverse()], logs);
    expect(await other.checks.judge(other.project, COMMIT)).toEqual({
      kind: "failed",
      gate: "verify",
      detail: printed,
    });
  });

  it("passes when GitHub ended a run of it, and the run that it made again ended well", async () => {
    const again = [cancelled("verify", 3), passed("verify", 9)];
    const one = checksOf(await stage.open(), [again]);
    expect(await one.checks.judge(one.project, COMMIT)).toEqual({ kind: "passed" });
    const other = checksOf(await stage.open(), [[...again].reverse()]);
    expect(await other.checks.judge(other.project, COMMIT)).toEqual({ kind: "passed" });
  });

  it("is run again when GitHub ended a run of it, though a later run of the same check was skipped", async () => {
    const before = [cancelled("verify", 7), skipped("verify", 9)];
    const { checks, project, changed } = checksOf(
      await stage.open(),
      [before],
      {},
      { again: { 7: [[...before, passed("verify", 10)]] } },
    );
    expect(await checks.judge(project, COMMIT)).toEqual({ kind: "passed" });
    expect(changed()).toEqual([`POST ${rerunOf(7)}`]);
  });

  it("counts no run that was skipped among the times that it was run", async () => {
    const before = [passed("lint", 4), cancelled("verify", 7), skipped("verify", 9)];
    const { checks, project, changed } = checksOf(
      await stage.open(),
      [before],
      {},
      { reruns: 1, again: { 7: [[...before, cancelled("verify", 10)]] } },
    );
    await expect(checks.judge(project, COMMIT)).rejects.toThrow(
      new Error(`${NOT_JUDGED} the check verify ended as cancelled. Times it was run: 2. ${SEEN(10)}`),
    );
    expect(changed()).toEqual([`POST ${rerunOf(7)}`]);
  });
});
