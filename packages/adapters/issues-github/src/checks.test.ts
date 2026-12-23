import { CommitIdSchema, MS_PER_MINUTE } from "@boros/kernel";
import { afterEach, describe, expect, it } from "vitest";
import { GitHubChecks } from "./checks.ts";
import type { FakeAnswer } from "./testing/fake-github.ts";
import { REPOSITORY, type Stage, shopWith, stages } from "./testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

const COMMIT = CommitIdSchema.parse("a".repeat(40));
const RUNS = `/repos/${REPOSITORY}/commits/${COMMIT}/check-runs?per_page=100`;

type Run = { id: number; name: string; status: string; conclusion: string | null; html_url?: string };
const run = (name: string, status: string, conclusion: string | null = null, id = 1): Run => ({
  id,
  name,
  status,
  conclusion,
  html_url: `https://github.com/${REPOSITORY}/runs/${id}`,
});

/**
 * The checks of a project of the stage, with a clock that a test moves by waiting: each wait takes
 * as long as it says and no time at all. `rounds` is what GitHub answers each time it is asked for
 * the checks of the commit, the last answer for ever after.
 */
function checksOf(
  { github, helper }: Stage,
  rounds: readonly Run[][],
  more: Record<string, FakeAnswer> = {},
  timeoutMinutes = 10,
) {
  // Not zero: how long was waited is told from two readings of the clock, not from one.
  let clock = 1_000_000;
  let asked = 0;
  const waits: number[] = [];
  github.answer = (call) => {
    if (call.path === RUNS) {
      const answer = rounds[Math.min(asked, rounds.length - 1)] ?? [];
      asked += 1;
      return { status: 200, body: { check_runs: answer } };
    }
    return more[call.path];
  };
  const checks = new GitHubChecks({
    api: github.url,
    timeoutMs: 300,
    now: () => clock,
    pause: async (ms) => {
      waits.push(ms);
      clock += ms;
    },
  });
  const project = shopWith(helper.program, { checks: { repository: REPOSITORY, timeoutMinutes } });
  return { checks, project, waits, times: () => asked };
}

describe("the checks that GitHub runs on a commit", () => {
  it("pass when every one of them ended well, and are waited for until then", async () => {
    const opened = await stage.open();
    const { checks, project, waits } = checksOf(opened, [
      [],
      [run("verify", "queued")],
      [run("verify", "in_progress"), run("mutation", "completed", "success", 2)],
      [
        run("verify", "completed", "success"),
        run("mutation", "completed", "skipped", 2),
        run("lint", "completed", "neutral", 3),
      ],
    ]);

    expect(await checks.judge(project, COMMIT)).toEqual({ kind: "passed" });
    expect(waits).toEqual([15_000, 15_000, 15_000]);
    const asked = opened.github.calls.filter((call) => call.path === RUNS);
    expect(asked).toHaveLength(4);
    expect(asked[0]?.headers.authorization).toBe(`Bearer ${opened.github.token}`);
  });

  it("refuse the work with the name of the check that did, where to see it, and the end of what it printed", async () => {
    const opened = await stage.open();
    const log = "2026-12-22T10:00:00.1234567Z first line\n2026-12-22T10:00:01.0000000Z 3 tests failed\n";
    const { checks, project } = checksOf(
      opened,
      [[run("mutation", "completed", "success", 2), run("verify", "completed", "failure", 7)]],
      {
        [`/repos/${REPOSITORY}/actions/jobs/7/logs`]: { status: 302, headers: { location: "/blob/7" } },
        "/blob/7": { status: 200, body: log },
      },
    );

    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as failure. https://github.com/${REPOSITORY}/runs/7\nThe end of what it printed:\nfirst line\n3 tests failed\n`,
    });
    const blob = opened.github.calls.find((call) => call.path === "/blob/7");
    expect(blob?.headers.authorization).toBeUndefined();
    const logs = opened.github.calls.find((call) => call.path.endsWith("/actions/jobs/7/logs"));
    expect(logs?.headers.authorization).toBe(`Bearer ${opened.github.token}`);
  });

  it("keep what a check printed up to its last error, without colours, and not what GitHub tidies up after", async () => {
    const opened = await stage.open();
    const red = `${String.fromCharCode(27)}[31m`;
    const plain = `${String.fromCharCode(27)}[1;39m`;
    const log = [
      "2026-12-22T10:00:00.1234567Z ##[error]a first error",
      `2026-12-22T10:00:01.0000000Z ${red}Not noticed:${plain} a line`,
      "2026-12-22T10:00:02.0000000Z  ##[error] is no mark in the middle of a line",
      "2026-12-22T10:00:03.0000000Z ##[error]Process completed with exit code 1.",
      "2026-12-22T10:00:04.0000000Z Post job cleanup.",
      "2026-12-22T10:00:05.0000000Z Cleaning up orphan processes",
      "",
    ].join("\n");
    const { checks, project } = checksOf(opened, [[run("verify", "completed", "failure", 7)]], {
      [`/repos/${REPOSITORY}/actions/jobs/7/logs`]: { status: 302, headers: { location: "/blob/7" } },
      "/blob/7": { status: 200, body: log },
    });

    expect(await checks.judge(project, COMMIT)).toMatchObject({
      detail: `The check verify at the remote ended as failure. https://github.com/${REPOSITORY}/runs/7\nThe end of what it printed:\n##[error]a first error\nNot noticed: a line\n ##[error] is no mark in the middle of a line\n##[error]Process completed with exit code 1.\n`,
    });
  });

  it("keep only the error when it is the first line that a check printed", async () => {
    const opened = await stage.open();
    const { checks, project } = checksOf(opened, [[run("verify", "completed", "failure", 7)]], {
      [`/repos/${REPOSITORY}/actions/jobs/7/logs`]: { status: 302, headers: { location: "/blob/7" } },
      "/blob/7": { status: 200, body: "##[error]no such workflow\nPost job cleanup.\n" },
    });

    expect(await checks.judge(project, COMMIT)).toMatchObject({
      detail: expect.stringMatching(/printed:\n##\[error\]no such workflow\n$/),
    });
  });

  it("name last the other checks that refused the work, after what the first one printed", async () => {
    const opened = await stage.open();
    const { checks, project } = checksOf(
      opened,
      [
        [
          run("verify", "completed", "failure", 7),
          run("lint", "completed", "success", 3),
          run("mutation", "completed", "failure", 2),
          run("audit", "completed", "timed_out", 9),
        ],
      ],
      {
        [`/repos/${REPOSITORY}/actions/jobs/9/logs`]: { status: 302, headers: { location: "/blob/9" } },
        "/blob/9": { status: 200, body: "too slow\n" },
      },
    );

    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "audit",
      detail: `The check audit at the remote ended as timed_out. https://github.com/${REPOSITORY}/runs/9\nThe end of what it printed:\ntoo slow\n\nThese checks refused the work too: mutation, verify.`,
    });
  });

  it.each(["failure", "cancelled", "timed_out", "action_required", "startup_failure"])(
    "refuse the work when a check ended as %s, also without its log",
    async (conclusion) => {
      const opened = await stage.open();
      const { checks, project } = checksOf(opened, [[run("verify", "completed", conclusion, 7)]]);
      expect(await checks.judge(project, COMMIT)).toEqual({
        kind: "failed",
        gate: "verify",
        detail: `The check verify at the remote ended as ${conclusion}. https://github.com/${REPOSITORY}/runs/7`,
      });
      // GitHub was asked for the checks and for the log, and for nothing else.
      expect(opened.github.asked()).toEqual([`GET ${RUNS}`, `GET /repos/${REPOSITORY}/actions/jobs/7/logs`]);
    },
  );

  it("say where no address to see the check was given, and nothing in its place", async () => {
    const bare = { id: 7, name: "verify", status: "completed", conclusion: "failure" };
    const { checks, project } = checksOf(await stage.open(), [[bare]]);
    expect(await checks.judge(project, COMMIT)).toMatchObject({
      detail: "The check verify at the remote ended as failure.",
    });
  });

  it.each([
    ["never answers", { [`/repos/${REPOSITORY}/actions/jobs/7/logs`]: "silence" }],
    [
      "is kept where nothing answers",
      {
        [`/repos/${REPOSITORY}/actions/jobs/7/logs`]: { status: 302, headers: { location: "/blob/7" } },
        "/blob/7": "silence",
      },
    ],
    [
      "is not where GitHub said",
      {
        [`/repos/${REPOSITORY}/actions/jobs/7/logs`]: { status: 302, headers: { location: "/blob/7" } },
        "/blob/7": { status: 404, body: "nothing here" },
      },
    ],
    [
      "is said to be somewhere else again",
      {
        [`/repos/${REPOSITORY}/actions/jobs/7/logs`]: { status: 302, headers: { location: "/blob/7" } },
        "/blob/7": { status: 302, headers: { location: "/elsewhere" } },
        "/elsewhere": { status: 200, body: "a log from somewhere else" },
      },
    ],
  ] as const)("refuse the work without a log when the log %s", async (_how, answers) => {
    const { checks, project } = checksOf(
      await stage.open(),
      [[run("verify", "completed", "failure", 7)]],
      answers,
    );
    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as failure. https://github.com/${REPOSITORY}/runs/7`,
    });
  });

  it("take the last run of a check that was run again, in whatever order GitHub lists them", async () => {
    const again = [run("verify", "completed", "failure", 3), run("verify", "completed", "success", 9)];
    const one = checksOf(await stage.open(), [again]);
    expect(await one.checks.judge(one.project, COMMIT)).toEqual({ kind: "passed" });
    const other = checksOf(await stage.open(), [[...again].reverse()]);
    expect(await other.checks.judge(other.project, COMMIT)).toEqual({ kind: "passed" });
  });

  it("refuse a commit that no check was started for, once a forge would have started one", async () => {
    const { checks, project, waits } = checksOf(await stage.open(), [[]]);
    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "checks",
      detail: `No check was started at the remote for the commit ${COMMIT}.`,
    });
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(3 * MS_PER_MINUTE);
  });

  it("refuse the work when a check does not end in the time of the project, naming the check", async () => {
    const { checks, project, waits } = checksOf(await stage.open(), [[run("verify", "in_progress")]]);
    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "verify",
      detail: "The check verify at the remote did not end in 10 minutes.",
    });
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(10 * MS_PER_MINUTE);
  });

  it("name the check that did not end, among the ones that did, and none when none was there", async () => {
    const mixed = [run("a-done", "completed", "success", 1), run("verify", "in_progress", null, 2)];
    const slow = checksOf(await stage.open(), [mixed]);
    expect(await slow.checks.judge(slow.project, COMMIT)).toMatchObject({ gate: "verify" });

    // A project that gives less time than a forge needs to start a check.
    const hasty = checksOf(await stage.open(), [[]], {}, 1);
    expect(await hasty.checks.judge(hasty.project, COMMIT)).toEqual({
      kind: "failed",
      gate: "checks",
      detail: "The check checks at the remote did not end in 1 minutes.",
    });
  });

  it("do not follow the address of a log that is reached another way than the API is", async () => {
    const opened = await stage.open();
    const { checks, project } = checksOf(opened, [[run("verify", "completed", "failure", 7)]], {
      [`/repos/${REPOSITORY}/actions/jobs/7/logs`]: {
        status: 302,
        headers: { location: "ftp://127.0.0.1/blob/7" },
      },
    });
    const outcome = await checks.judge(project, COMMIT);
    expect(outcome).toMatchObject({ kind: "failed", gate: "verify" });
    expect(JSON.stringify(outcome)).not.toContain("printed");
  });

  it("ask the program of the project for the secret, and say so when a project names no checks", async () => {
    const opened = await stage.open();
    const { checks, project } = checksOf(opened, [[run("verify", "completed", "success")]]);
    await checks.judge(project, COMMIT);
    expect(opened.helper.times()).toBe(1);
    await expect(checks.judge(shopWith(opened.helper.program), COMMIT)).rejects.toThrow(
      "The project shop names no checks at its remote.",
    );
  });
});
