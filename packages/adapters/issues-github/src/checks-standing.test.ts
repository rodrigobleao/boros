import { afterEach, describe, expect, it } from "vitest";
import { COMMIT, checksOf, logAt, RUNS, type Run, run } from "./testing/judging.ts";
import { REPOSITORY, shopWith, stages } from "./testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

const LOGS = (id: number) => `GET /repos/${REPOSITORY}/actions/jobs/${id}/logs`;

const passed = (name: string, id: number) => run(name, "completed", "success", id);
const failed = (name: string, id: number) => run(name, "completed", "failure", id);
const cancelled = (name: string, id: number) => run(name, "completed", "cancelled", id);
const passedOver = (name: string, id: number) => run(name, "completed", "skipped", id);
const going = (name: string, id: number) => run(name, "in_progress", null, id);

const TOLD_NOTHING = "The mutation gate could tell nothing about this change.\n";
const OUT_OF_TIME =
  "##[error]The job running on runner GitHub Actions 12 has exceeded the maximum execution time of 30 minutes.\n";

async function askStandingOf(runs: readonly Run[], logs: Record<number, string> = {}) {
  const opened = await stage.open();
  const answers = Object.entries(logs).map(([id, log]) => logAt(Number(id), log));
  const { checks, project, waits, changed } = checksOf(opened, [[...runs]], Object.assign({}, ...answers));
  const standing = await checks.standing(project, COMMIT);
  expect(waits).toEqual([]);
  expect(changed()).toEqual([]);
  return { standing, asked: opened.github.asked() };
}

describe("how the checks of a commit stand at GitHub", () => {
  it("is read once, without waiting, whether the checks passed, still go on or were never started", async () => {
    const skipped = run("mutation", "completed", "skipped", 2);
    const neutral = run("lint", "completed", "neutral", 3);
    const done = await askStandingOf([passed("verify", 1), skipped, neutral]);
    expect(done).toEqual({ standing: { kind: "passed" }, asked: [`GET ${RUNS}`] });
    const slow = await askStandingOf([passed("lint", 1), going("verify", 2)]);
    expect(slow).toEqual({ standing: { kind: "unfinished" }, asked: [`GET ${RUNS}`] });
    const never = await askStandingOf([]);
    expect(never).toEqual({ standing: { kind: "none" }, asked: [`GET ${RUNS}`] });
  });

  it.each([
    [422, "No commit found for SHA"],
    [404, "Not Found"],
  ])(
    "is none for a commit that GitHub answers %i to, as for one it was never sent",
    async (status, message) => {
      const opened = await stage.open();
      const { checks, project, waits } = checksOf(opened, []);
      opened.github.answer = () => ({ status, body: { message } });

      expect(await checks.standing(project, COMMIT)).toEqual({ kind: "none" });
      expect(waits).toEqual([]);
      expect(opened.github.asked()).toEqual([`GET ${RUNS}`]);
      await expect(checks.judge(project, COMMIT)).rejects.toThrow(`GitHub answered ${status} to GET ${RUNS}`);
    },
  );

  it.each([401, 403, 500])("is not known, and fails, when GitHub answers %i", async (status) => {
    const opened = await stage.open();
    const { checks, project } = checksOf(opened, []);
    opened.github.answer = () => ({ status, body: { message: "Not now" } });
    await expect(checks.standing(project, COMMIT)).rejects.toThrow(
      new Error(`GitHub answered ${status} to GET ${RUNS}: Not now`),
    );
  });

  it("is not known, and fails, when GitHub gives no answer", async () => {
    const opened = await stage.open();
    const { checks, project } = checksOf(opened, []);
    opened.github.answer = () => "silence";
    await expect(checks.standing(project, COMMIT)).rejects.toThrow(`GitHub gave no answer to GET ${RUNS}`);
  });

  it("fails as a judgement does for a project that names no checks", async () => {
    const opened = await stage.open();
    const { checks } = checksOf(opened, [[passed("verify", 1)]]);
    await expect(checks.standing(shopWith(opened.helper.program), COMMIT)).rejects.toThrow(
      "The project shop names no checks at its remote.",
    );
    expect(opened.github.asked()).toEqual([]);
  });

  it("goes by the newest run of each check by its number, in whatever order GitHub lists them", async () => {
    const judgedAtLast = [passed("verify", 9), cancelled("verify", 3)];
    expect((await askStandingOf(judgedAtLast)).standing).toEqual({ kind: "passed" });
    const droppedAtLast = [cancelled("verify", 9), passed("verify", 3)];
    const canceled = { 9: "##[error]The operation was canceled.\n" };
    expect((await askStandingOf(droppedAtLast, canceled)).standing).toEqual({ kind: "unfinished" });
    const cured = [passed("verify", 9), failed("verify", 3)];
    expect((await askStandingOf(cured)).standing).toEqual({ kind: "passed" });
    const broken = [failed("verify", 9), passed("verify", 3)];
    expect((await askStandingOf(broken)).standing).toEqual({ kind: "refused", check: "verify", runs: 1 });
    const goingAfter = [going("verify", 9), failed("verify", 3)];
    expect((await askStandingOf(goingAfter)).standing).toEqual({ kind: "unfinished" });
  });

  it("takes no run that was skipped for the newest, since it ran nothing, so it hides no run that refused the work or goes on", async () => {
    const pushRefused = [
      passed("verify", 3),
      failed("mutation", 4),
      passed("verify", 8),
      passedOver("mutation", 9),
    ];
    expect((await askStandingOf(pushRefused)).standing).toEqual({
      kind: "refused",
      check: "mutation",
      runs: 1,
    });
    const pushGoing = [going("mutation", 4), passedOver("mutation", 9), passed("verify", 3)];
    expect((await askStandingOf(pushGoing)).standing).toEqual({ kind: "unfinished" });
    const pushPassed = [passed("mutation", 4), passedOver("mutation", 9)];
    expect((await askStandingOf(pushPassed)).standing).toEqual({ kind: "passed" });
    const onlySkipped = [passedOver("mutation", 9), passed("lint", 3)];
    expect((await askStandingOf(onlySkipped)).standing).toEqual({ kind: "passed" });
  });

  it("names a check that the project says is certain before the others that refused the work", async () => {
    const opened = await stage.open();
    const runs = [failed("lint", 1), failed("mutation", 2)];
    const logs = { ...logAt(1, "a line too long\n"), ...logAt(2, "3 unnoticed\n") };
    const { checks } = checksOf(opened, [runs], logs);
    const certain = shopWith(opened.helper.program, {
      checks: { repository: REPOSITORY, timeoutMinutes: 10, certain: ["mutation"] },
    });
    expect(await checks.standing(certain, COMMIT)).toEqual({ kind: "refused", check: "mutation", runs: 1 });
  });
});

describe("a failed check whose log says it could tell nothing", () => {
  it("leaves the commit unfinished, and neither refused nor passed", async () => {
    const runs = [passed("verify", 7), failed("mutation", 5)];
    const { standing, asked } = await askStandingOf(runs, { 5: TOLD_NOTHING });
    expect(standing).toEqual({ kind: "unfinished" });
    expect(asked).toEqual([`GET ${RUNS}`, LOGS(5), "GET /blob/5"]);
  });

  it("is not the one named beside a check that refused the work", async () => {
    const runs = [failed("mutation", 5), failed("verify", 7)];
    const { standing } = await askStandingOf(runs, { 5: TOLD_NOTHING, 7: "3 tests failed\n" });
    expect(standing).toEqual({ kind: "refused", check: "verify", runs: 1 });
  });

  it("is not counted among the runs of the check that refused the work", async () => {
    const runs = [failed("mutation", 5), failed("mutation", 6), failed("mutation", 7)];
    const { standing } = await askStandingOf(runs, { 6: TOLD_NOTHING });
    expect(standing).toEqual({ kind: "refused", check: "mutation", runs: 2 });
  });
});

describe("a check that GitHub cancelled", () => {
  it("leaves the commit unfinished when its log does not say that it ran out of time, and is not run again", async () => {
    const runs = [cancelled("verify", 7), passed("lint", 2)];
    const { standing } = await askStandingOf(runs, { 7: "##[error]The operation was canceled.\n" });
    expect(standing).toEqual({ kind: "unfinished" });
  });

  it("refused the work when every check ended and its log says that it ran out of its own time", async () => {
    const runs = [cancelled("audit", 3), cancelled("verify", 7), passed("lint", 2)];
    const { standing } = await askStandingOf(runs, { 7: OUT_OF_TIME });
    expect(standing).toEqual({ kind: "refused", check: "verify", runs: 1 });
  });

  it("leaves the commit unfinished while another check goes on, and its log is not read before that ends", async () => {
    const runs = [cancelled("verify", 7), going("lint", 2)];
    const { standing, asked } = await askStandingOf(runs, { 7: OUT_OF_TIME });
    expect(standing).toEqual({ kind: "unfinished" });
    expect(asked).toEqual([`GET ${RUNS}`]);
  });

  it("is named after a check that failed, whatever their names", async () => {
    const runs = [cancelled("audit", 3), failed("verify", 7)];
    const { standing } = await askStandingOf(runs, { 3: OUT_OF_TIME });
    expect(standing).toEqual({ kind: "refused", check: "verify", runs: 1 });
  });

  it("counts among the refusing runs of a check only when it ran out of time, also while another check goes on", async () => {
    const runs = [cancelled("verify", 5), cancelled("verify", 6), failed("verify", 7)];
    const twice = { kind: "refused", check: "verify", runs: 2 };
    expect((await askStandingOf(runs, { 5: OUT_OF_TIME })).standing).toEqual(twice);
    expect((await askStandingOf([...runs, going("lint", 8)], { 5: OUT_OF_TIME })).standing).toEqual(twice);
  });
});
