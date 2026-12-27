import { MS_PER_MINUTE } from "@boros/kernel";
import { afterEach, describe, expect, it } from "vitest";
import { COMMIT, checksOf, logAt, RUNS, run } from "./testing/judging.ts";
import { REPOSITORY, shopWith, stages } from "./testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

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

  it("keep the end of a long log up to its last error, far from its end, as they come", async () => {
    const opened = await stage.open();
    const steps = Array.from({ length: 3_000 }, (_, line) => `2026-12-22T10:00:00.0000000Z step ${line}`);
    const tidy = Array.from({ length: 20_000 }, (_, line) => `2026-12-22T10:01:00.0000000Z tidy ${line}`);
    const failed = "2026-12-22T10:00:59.0000000Z ##[error]Process completed with exit code 1.";
    const log = [...steps, failed, ...tidy, ""].join("\n");
    const { checks, project } = checksOf(opened, [[run("verify", "completed", "failure", 7)]], logAt(7, log));

    const unstamped = [...steps, failed].map((line) => line.replace(/^\S+ /, ""));
    const printed = `${unstamped.join("\n")}\n`.slice(-6_000);
    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as failure. https://github.com/${REPOSITORY}/runs/7\nThe end of what it printed:\n${printed}`,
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

  it("tell every check that refused the work, in the order of their names, with the end of what it printed, or by its heading alone when its log cannot be had", async () => {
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
      { ...logAt(9, "too slow\n"), ...logAt(7, "3 tests failed\n") },
    );

    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "audit",
      detail: `The check audit at the remote ended as timed_out. https://github.com/${REPOSITORY}/runs/9\nThe end of what it printed:\ntoo slow\n\nThe check mutation at the remote ended as failure. https://github.com/${REPOSITORY}/runs/2\nThe check verify at the remote ended as failure. https://github.com/${REPOSITORY}/runs/7\nThe end of what it printed:\n3 tests failed\n`,
      certain: false,
    });
  });

  it.each([
    ["failure", {}],
    ["timed_out", { certain: false }],
    ["action_required", {}],
    ["a way that nobody knows", {}],
    [null, {}],
  ])(
    "refuse the work when a check ended as %s, also without its log",
    async (conclusion, saidOfCertainty) => {
      const opened = await stage.open();
      const { checks, project } = checksOf(opened, [[run("verify", "completed", conclusion, 7)]]);
      expect(await checks.judge(project, COMMIT)).toEqual({
        kind: "failed",
        gate: "verify",
        detail: `The check verify at the remote ended as ${conclusion}. https://github.com/${REPOSITORY}/runs/7`,
        ...saidOfCertainty,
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

  it("refuse the work when a check does not end in the time of the project, naming the check", async () => {
    const { checks, project, waits } = checksOf(await stage.open(), [[run("verify", "in_progress")]]);
    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "verify",
      detail: "The check verify at the remote did not end in 10 minutes.",
    });
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(10 * MS_PER_MINUTE);
  });

  it("name the check that did not end, among the ones that did", async () => {
    const mixed = [run("a-done", "completed", "success", 1), run("verify", "in_progress", null, 2)];
    const slow = checksOf(await stage.open(), [mixed]);
    expect(await slow.checks.judge(slow.project, COMMIT)).toMatchObject({ gate: "verify" });
  });

  it("are not answered while one still runs, though another refused the work: no log is asked for until all ended", async () => {
    const opened = await stage.open();
    const refused = run("verify", "completed", "failure", 7);
    const { checks, project, waits } = checksOf(
      opened,
      [
        [refused, run("audit", "queued", null, 2)],
        [refused, run("audit", "in_progress", null, 2)],
        [refused, run("audit", "completed", "success", 2)],
      ],
      logAt(7, "3 tests failed\n"),
    );

    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as failure. https://github.com/${REPOSITORY}/runs/7\nThe end of what it printed:\n3 tests failed\n`,
    });
    expect(waits).toEqual([15_000, 15_000]);
    const listing = `GET ${RUNS}`;
    const log = `GET /repos/${REPOSITORY}/actions/jobs/7/logs`;
    expect(opened.github.asked()).toEqual([listing, listing, listing, log, "GET /blob/7"]);
  });

  it("refuse the work by the one that refused it when others do not end in the time of the project, and name those last, apart from the ones that had time left", async () => {
    const opened = await stage.open();
    const slow = [run("zip", "queued", null, 9), run("audit", "in_progress", null, 2)];
    const { checks, project, waits } = checksOf(
      opened,
      [[...slow, run("verify", "completed", "failure", 7), run("build", "completed", "stale", 4)]],
      logAt(7, "3 tests failed\n"),
      { startTimeoutMinutes: 11 },
    );

    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as failure. https://github.com/${REPOSITORY}/runs/7\nThe end of what it printed:\n3 tests failed\n\nThese checks did not end well either: build (stale).\nThese checks did not end in 10 minutes: audit.\nThese checks had not ended: zip.`,
    });
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(10 * MS_PER_MINUTE);
    const logs = opened.github.asked().filter((call) => call !== `GET ${RUNS}`);
    expect(logs).toEqual([`GET /repos/${REPOSITORY}/actions/jobs/7/logs`, "GET /blob/7"]);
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
