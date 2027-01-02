import { MS_PER_MINUTE } from "@boros/kernel";
import { afterEach, describe, expect, it } from "vitest";
import {
  annotationsPathOf,
  COMMIT,
  checksOf,
  logAt,
  RUNS,
  rerunOf,
  run,
  SUITES,
} from "../../testing/judging.ts";
import { REPOSITORY, stages } from "../../testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

const LOGS = (id: number) => `GET /repos/${REPOSITORY}/actions/jobs/${id}/logs`;
const SEEN = (id: number) => `https://github.com/${REPOSITORY}/runs/${id}`;
const NOT_JUDGED = `The checks at the remote did not judge the commit ${COMMIT}:`;

/**
 * How many times GitHub had listed the runs when a call first reached it: what GitHub was showing
 * when boros asked, and not the order in which boros read everything else.
 */
function listingsBefore(asked: readonly string[], call: string): number {
  const at = asked.indexOf(call);
  expect(at, `${call} was not asked`).toBeGreaterThanOrEqual(0);
  return asked.slice(0, at).filter((each) => each === `GET ${RUNS}`).length;
}

const cancelled = (name: string, id: number) => run(name, "completed", "cancelled", id);
const passed = (name: string, id: number) => run(name, "completed", "success", id);

/** What GitHub writes in the log of a job that it ended at the time limit of the job. */
const OVER_TIME = [
  "2026-12-22T10:00:00.0000000Z 41 tests passed",
  "2026-12-22T10:30:00.0000000Z ##[error]The job running on runner GitHub Actions 12 has exceeded the maximum execution time of 30 minutes.",
  "2026-12-22T10:30:01.0000000Z ##[error]The operation was canceled.",
  "2026-12-22T10:30:02.0000000Z Cleaning up orphan processes",
  "",
].join("\n");

describe("a check that GitHub ended before it judged the work", () => {
  it("is run again when GitHub is asked, and the checks pass when the new run ends well", async () => {
    const opened = await stage.open();
    const first = cancelled("verify", 7);
    const { checks, project, waits, changed } = checksOf(
      opened,
      [[first]],
      logAt(7, "##[error]The operation was canceled.\n"),
      {
        // GitHub takes the request, and lists the new run only a while later.
        again: { 7: [[first], [run("verify", "in_progress", null, 8), first], [first, passed("verify", 8)]] },
      },
    );

    expect(await checks.judge(project, COMMIT)).toEqual({ kind: "passed" });
    expect(changed()).toEqual([`POST ${rerunOf(7)}`]);
    expect(waits).toEqual([15_000, 15_000, 15_000]);
    const asked = opened.github.calls.find((call) => call.method === "POST");
    expect(asked?.headers.authorization).toBe(`Bearer ${opened.github.token}`);
  });

  it.each([
    { conclusion: "cancelled", askedAfterItsLog: [`GET ${annotationsPathOf(7)}`] },
    { conclusion: "startup_failure", askedAfterItsLog: [] },
    { conclusion: "stale", askedAfterItsLog: [] },
  ])(
    "refuses nothing when it ended as $conclusion: with no run left, the question fails and says what happened",
    async ({ conclusion, askedAfterItsLog }) => {
      const opened = await stage.open();
      const dropped = [[run("lint", "completed", "success", 2), run("verify", "completed", conclusion, 7)]];
      const { checks, project } = checksOf(opened, dropped, {}, { reruns: 0 });

      await expect(checks.judge(project, COMMIT)).rejects.toThrow(
        new Error(`${NOT_JUDGED} the check verify ended as ${conclusion}. Times it was run: 1. ${SEEN(7)}`),
      );
      expect(opened.github.asked()).toEqual([`GET ${SUITES}`, `GET ${RUNS}`, LOGS(7), ...askedAfterItsLog]);
    },
  );

  it("is run again as many times as the project says, and then the question fails", async () => {
    const opened = await stage.open();
    const runs = [cancelled("verify", 7), cancelled("verify", 8), cancelled("verify", 9)];
    const { checks, project, changed } = checksOf(
      opened,
      [runs.slice(0, 1)],
      {},
      {
        again: { 7: [runs.slice(0, 2)], 8: [runs] },
      },
    );

    await expect(checks.judge(project, COMMIT)).rejects.toThrow(
      new Error(`${NOT_JUDGED} the check verify ended as cancelled. Times it was run: 3. ${SEEN(9)}`),
    );
    expect(changed()).toEqual([`POST ${rerunOf(7)}`, `POST ${rerunOf(8)}`]);
  });

  it("is run again by the number of its check run, which is the number of its job in GitHub Actions too", async () => {
    const opened = await stage.open();
    const { checks, project, changed } = checksOf(
      opened,
      [[cancelled("verify", 7)]],
      {},
      { again: { 7: [[passed("verify", 8)]] } },
    );

    expect(await checks.judge(project, COMMIT)).toEqual({ kind: "passed" });
    expect(changed()).toEqual([expect.stringMatching(/^POST .*\/actions\/jobs\/7\/rerun$/)]);
  });

  it("is not run again once whoever waits for the checks gave up, and the question fails", async () => {
    const opened = await stage.open();
    const { checks, project, changed } = checksOf(opened, [[cancelled("verify", 7)]]);

    await expect(checks.judge(project, COMMIT, () => true)).rejects.toThrow(
      new Error(
        `${NOT_JUDGED} the check verify ended as cancelled. Times it was run: 1. ${SEEN(7)} It was not run again: nobody waits for it any more.`,
      ),
    );
    await expect(checks.judgeTrunk(project, COMMIT, async () => true)).rejects.toThrow(
      "nobody waits for it any more.",
    );
    expect(changed()).toEqual([]);
  });

  it("is counted from the runs that GitHub lists, so a boros that starts again asks for no run too many", async () => {
    const spent = await stage.open();
    const runs = [cancelled("verify", 9), cancelled("verify", 7), cancelled("verify", 8)];
    const after = checksOf(spent, [runs]);
    await expect(after.checks.judge(after.project, COMMIT)).rejects.toThrow("Times it was run: 3.");
    expect(after.changed()).toEqual([]);

    // One run is left: the boros before this one had asked for the second, and died.
    const left = await stage.open();
    const once = checksOf(
      left,
      [runs.slice(1)],
      {},
      { again: { 8: [[...runs.slice(1), passed("verify", 9)]] } },
    );
    expect(await once.checks.judge(once.project, COMMIT)).toEqual({ kind: "passed" });
    expect(once.changed()).toEqual([`POST ${rerunOf(8)}`]);
  });

  it("is not a reason to fail when GitHub refuses to run it again: the question fails, and says what GitHub said", async () => {
    const opened = await stage.open();
    const refusal = { status: 403, body: { message: "Resource not accessible by personal access token" } };
    const { checks, project } = checksOf(opened, [[cancelled("verify", 7)]], { [rerunOf(7)]: refusal });

    await expect(checks.judge(project, COMMIT)).rejects.toThrow(
      new Error(
        `${NOT_JUDGED} the check verify ended as cancelled. Times it was run: 1. ${SEEN(7)} It was not run again: GitHub answered 403 to POST ${rerunOf(7)}: Resource not accessible by personal access token`,
      ),
    );
  });

  it("says so without an address when GitHub gave none", async () => {
    const bare = { id: 7, name: "verify", status: "completed", conclusion: "stale" };
    const { checks, project } = checksOf(await stage.open(), [[bare]], {}, { reruns: 0 });
    await expect(checks.judge(project, COMMIT)).rejects.toThrow(
      new Error(`${NOT_JUDGED} the check verify ended as stale. Times it was run: 1.`),
    );
  });

  it("refused the work after all when GitHub ended it at its time limit: the log says so", async () => {
    const opened = await stage.open();
    const { checks, project, changed } = checksOf(opened, [[cancelled("verify", 7)]], logAt(7, OVER_TIME));

    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as cancelled. ${SEEN(7)}\nThe end of what it printed:\n41 tests passed\n##[error]The job running on runner GitHub Actions 12 has exceeded the maximum execution time of 30 minutes.\n##[error]The operation was canceled.\n`,
      certain: false,
    });
    expect(changed()).toEqual([]);
  });

  it("is not taken for one that ran out of time by a line that only looks like it", async () => {
    const opened = await stage.open();
    const log = [
      "##[error]The upload exceeded the maximum size.",
      "##[error]Its execution time was not told.",
      "A line that is no error: the job has exceeded the maximum execution time.",
      "",
    ].join("\n");
    const first = cancelled("verify", 7);
    const { checks, project, changed } = checksOf(opened, [[first]], logAt(7, log), {
      again: { 7: [[first, passed("verify", 8)]] },
    });

    expect(await checks.judge(project, COMMIT)).toEqual({ kind: "passed" });
    expect(changed()).toEqual([`POST ${rerunOf(7)}`]);
  });

  it("is not asked about while another check still runs, and is run again once every one ended", async () => {
    const opened = await stage.open();
    const dropped = cancelled("verify", 7);
    const { checks, project, changed } = checksOf(
      opened,
      [
        [dropped, run("lint", "in_progress", null, 2)],
        [dropped, passed("lint", 2)],
      ],
      {},
      { again: { 7: [[dropped, passed("lint", 2), passed("verify", 8)]] } },
    );

    expect(await checks.judge(project, COMMIT)).toEqual({ kind: "passed" });
    expect(changed()).toEqual([`POST ${rerunOf(7)}`]);
    // GitHub lists lint as ended from its second listing on: neither its log nor a new run is asked before.
    expect(listingsBefore(opened.github.asked(), LOGS(7))).toBeGreaterThanOrEqual(2);
    expect(listingsBefore(opened.github.asked(), `POST ${rerunOf(7)}`)).toBeGreaterThanOrEqual(2);
  });

  it("is run again alone: the next one waits until the new run of the first ended", async () => {
    const opened = await stage.open();
    const both = [cancelled("audit", 3), cancelled("verify", 7)];
    const { checks, project, changed } = checksOf(
      opened,
      [both],
      {},
      {
        again: {
          3: [
            [...both, run("audit", "in_progress", null, 8)],
            [...both, passed("audit", 8)],
          ],
          7: [[...both, passed("audit", 8), passed("verify", 9)]],
        },
      },
    );

    expect(await checks.judge(project, COMMIT)).toEqual({ kind: "passed" });
    expect(changed()).toEqual([`POST ${rerunOf(3)}`, `POST ${rerunOf(7)}`]);
    // After the rerun of audit, GitHub lists its new run as ended from its second listing on.
    const asked = opened.github.asked();
    const between = listingsBefore(asked, `POST ${rerunOf(7)}`) - listingsBefore(asked, `POST ${rerunOf(3)}`);
    expect(between).toBeGreaterThanOrEqual(2);
  });

  it("is not judged when the run that GitHub promised never shows: it was not started in its time", async () => {
    const opened = await stage.open();
    const first = cancelled("verify", 7);
    const { checks, project, waits, changed } = checksOf(opened, [[first]], {}, { again: { 7: [[first]] } });

    await expect(checks.judge(project, COMMIT)).rejects.toThrow(
      new Error(`${NOT_JUDGED} the check verify was not started in 5 minutes. ${SEEN(7)}`),
    );
    expect(changed()).toEqual([`POST ${rerunOf(7)}`]);
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(5 * MS_PER_MINUTE);
  });
});

describe("a check that refused the work, beside one that GitHub ended", () => {
  it("is the one that is named, with what it printed, whatever their names: nothing is run again", async () => {
    const opened = await stage.open();
    const runs = [cancelled("audit", 3), run("verify", "completed", "failure", 7), passed("lint", 2)];
    const { checks, project } = checksOf(opened, [[...runs, run("build", "completed", "stale", 4)]], {
      ...logAt(7, "3 tests failed\n"),
    });

    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as failure. ${SEEN(7)}\nThe end of what it printed:\n3 tests failed\n\nThese checks did not end well either: audit (cancelled), build (stale).`,
    });
    expect(opened.github.asked()).toEqual([`GET ${SUITES}`, `GET ${RUNS}`, LOGS(7), "GET /blob/7"]);
  });

  it("is the one that ran out of time, among the ones that GitHub ended", async () => {
    const opened = await stage.open();
    const runs = [cancelled("audit", 3), cancelled("verify", 7), cancelled("zip", 9)];
    const { checks, project, changed } = checksOf(opened, [runs], logAt(7, OVER_TIME));

    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as cancelled. ${SEEN(7)}\nThe end of what it printed:\n41 tests passed\n##[error]The job running on runner GitHub Actions 12 has exceeded the maximum execution time of 30 minutes.\n##[error]The operation was canceled.\n\nThese checks did not end well either: audit (cancelled), zip (cancelled).`,
      certain: false,
    });
    expect(changed()).toEqual([]);
  });
});

describe("a commit that no check was started for", () => {
  it("is not refused: once a forge would have started one, the question fails", async () => {
    const { checks, project, waits } = checksOf(await stage.open(), [[]]);
    await expect(checks.judge(project, COMMIT)).rejects.toThrow(
      new Error(`${NOT_JUDGED} no check was started for it.`),
    );
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(3 * MS_PER_MINUTE);
  });

  it("is waited for no longer than the project gives its checks, and is not refused then either", async () => {
    const hasty = checksOf(await stage.open(), [[]], {}, { timeoutMinutes: 1 });
    await expect(hasty.checks.judge(hasty.project, COMMIT)).rejects.toThrow("no check was started for it.");
    expect(hasty.waits.reduce((sum, ms) => sum + ms, 0)).toBe(MS_PER_MINUTE);
  });
});
