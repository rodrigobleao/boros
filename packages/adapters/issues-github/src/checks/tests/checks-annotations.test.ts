import { afterEach, describe, expect, it } from "vitest";
import type { FakeAnswer } from "../../testing/fake-github.ts";
import {
  annotationsAt,
  annotationsPathOf,
  COMMIT,
  checksOf,
  logAt,
  RUNS,
  rerunOf,
  run,
} from "../../testing/judging.ts";
import { REPOSITORY, stages } from "../../testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

const LOGS = (id: number) => `/repos/${REPOSITORY}/actions/jobs/${id}/logs`;
const SEEN = (id: number) => `https://github.com/${REPOSITORY}/runs/${id}`;

const cancelled = (name: string, id: number) => run(name, "completed", "cancelled", id);
const passed = (name: string, id: number) => run(name, "completed", "success", id);

const TIME_LIMIT = "The job has exceeded the maximum execution time of 10m0s";
const LOOKS_LIKE_IT = "The upload exceeded the maximum size.";
const LOG_THAT_GIVES_NO_REASON = "##[error]The operation was canceled.\n";

const refusalFor = (detail: string) => ({ kind: "failed", gate: "verify", detail, certain: false });

describe("a cancelled job whose annotation names the time limit of the job", () => {
  it("refused the work, and is not run again, when its log says only that it was cancelled", async () => {
    const { checks, project, changed } = checksOf(await stage.open(), [[cancelled("verify", 7)]], {
      ...logAt(7, LOG_THAT_GIVES_NO_REASON),
      ...annotationsAt(7, [TIME_LIMIT]),
    });

    expect(await checks.judge(project, COMMIT)).toEqual(
      refusalFor(
        `The check verify at the remote ended as cancelled. ${SEEN(7)}\nThe end of what it printed:\n${LOG_THAT_GIVES_NO_REASON}\nGitHub says of it: ${TIME_LIMIT}`,
      ),
    );
    expect(changed()).toEqual([]);
  });

  it.each<{ log: string; answers: Record<string, FakeAnswer> }>([
    { log: "is not there", answers: {} },
    { log: "is never answered", answers: { [LOGS(7)]: "silence" } },
    { log: "is empty", answers: logAt(7, "") },
  ])("refused the work, and is not run again, when its log $log", async ({ answers }) => {
    const { checks, project, changed } = checksOf(await stage.open(), [[cancelled("verify", 7)]], {
      ...answers,
      ...annotationsAt(7, [TIME_LIMIT]),
    });

    expect(await checks.judge(project, COMMIT)).toEqual(
      refusalFor(
        `The check verify at the remote ended as cancelled. ${SEEN(7)}\nGitHub says of it: ${TIME_LIMIT}`,
      ),
    );
    expect(changed()).toEqual([]);
  });

  it("refused the work when that annotation is not the first of the list", async () => {
    const { checks, project, changed } = checksOf(
      await stage.open(),
      [[cancelled("verify", 7)]],
      annotationsAt(7, [LOOKS_LIKE_IT, null, TIME_LIMIT]),
    );

    expect(await checks.judge(project, COMMIT)).toEqual(
      refusalFor(
        `The check verify at the remote ended as cancelled. ${SEEN(7)}\nGitHub says of it: ${TIME_LIMIT}`,
      ),
    );
    expect(changed()).toEqual([]);
  });

  it("is the one that is named, among the others that GitHub ended", async () => {
    const runs = [cancelled("audit", 3), cancelled("verify", 7), cancelled("zip", 9)];
    const { checks, project, changed } = checksOf(await stage.open(), [runs], {
      ...annotationsAt(3, [LOOKS_LIKE_IT]),
      ...annotationsAt(7, [TIME_LIMIT]),
    });

    expect(await checks.judge(project, COMMIT)).toEqual(
      refusalFor(
        `The check verify at the remote ended as cancelled. ${SEEN(7)}\nGitHub says of it: ${TIME_LIMIT}\nThese checks did not end well either: audit (cancelled), zip (cancelled).`,
      ),
    );
    expect(changed()).toEqual([]);
  });
});

describe("a cancelled job of which nothing that can be read names the time limit", () => {
  it.each<{ annotations: string; answers: Record<string, FakeAnswer> }>([
    { annotations: "only look like it", answers: annotationsAt(7, ["Canceled.", LOOKS_LIKE_IT]) },
    { annotations: "are refused with 403", answers: { [annotationsPathOf(7)]: { status: 403 } } },
    { annotations: "are refused with 404", answers: { [annotationsPathOf(7)]: { status: 404 } } },
    { annotations: "are never answered", answers: { [annotationsPathOf(7)]: "silence" } },
    {
      annotations: "are not a list",
      answers: { [annotationsPathOf(7)]: { status: 200, body: { message: TIME_LIMIT } } },
    },
  ])(
    "is run again, and passes when the new run passes, when its annotations $annotations",
    async ({ answers }) => {
      const first = cancelled("verify", 7);
      const opened = await stage.open();
      const { checks, project, changed } = checksOf(
        opened,
        [[first]],
        { ...logAt(7, LOG_THAT_GIVES_NO_REASON), ...answers },
        { again: { 7: [[first, passed("verify", 8)]] } },
      );

      expect(await checks.judge(project, COMMIT)).toEqual({ kind: "passed" });
      expect(changed()).toEqual([`POST ${rerunOf(7)}`]);
      expect(opened.github.asked()).toContain(`GET ${annotationsPathOf(7)}`);
    },
  );

  it("is run again as many times as the project says, and then the question fails", async () => {
    const runs = [cancelled("verify", 7), cancelled("verify", 8)];
    const { checks, project, changed } = checksOf(
      await stage.open(),
      [runs.slice(0, 1)],
      { ...annotationsAt(7, [LOOKS_LIKE_IT]), [annotationsPathOf(8)]: { status: 403 } },
      { reruns: 1, again: { 7: [runs] } },
    );

    await expect(checks.judge(project, COMMIT)).rejects.toThrow(
      new Error(
        `The checks at the remote did not judge the commit ${COMMIT}: the check verify ended as cancelled. Times it was run: 2. ${SEEN(8)}`,
      ),
    );
    expect(changed()).toEqual([`POST ${rerunOf(7)}`]);
  });
});

describe("the annotations of a check", () => {
  it("are not asked for when the log of a cancelled job names the time limit", async () => {
    const opened = await stage.open();
    const log = `##[error]${TIME_LIMIT}\n`;
    const { checks, project } = checksOf(opened, [[cancelled("verify", 7)]], {
      ...logAt(7, log),
      ...annotationsAt(7, [TIME_LIMIT]),
    });

    expect(await checks.judge(project, COMMIT)).toEqual(
      refusalFor(
        `The check verify at the remote ended as cancelled. ${SEEN(7)}\nThe end of what it printed:\n${log}`,
      ),
    );
    expect(opened.github.asked()).toEqual([`GET ${RUNS}`, `GET ${LOGS(7)}`, "GET /blob/7"]);
  });

  it.each(["timed_out", "failure"])("are not asked for when it ended as %s", async (conclusion) => {
    const opened = await stage.open();
    const { checks, project } = checksOf(
      opened,
      [[run("verify", "completed", conclusion, 7)]],
      annotationsAt(7, [TIME_LIMIT]),
    );

    expect(await checks.judge(project, COMMIT)).toMatchObject({
      kind: "failed",
      detail: `The check verify at the remote ended as ${conclusion}. ${SEEN(7)}`,
    });
    expect(opened.github.asked()).toEqual([`GET ${RUNS}`, `GET ${LOGS(7)}`]);
  });

  it("are not asked for while another check still runs", async () => {
    const opened = await stage.open();
    const first = cancelled("verify", 7);
    const { checks, project } = checksOf(
      opened,
      [
        [first, run("lint", "in_progress", null, 2)],
        [first, passed("lint", 2)],
      ],
      annotationsAt(7, [TIME_LIMIT]),
    );

    expect(await checks.judge(project, COMMIT)).toMatchObject({ kind: "failed", gate: "verify" });
    expect(opened.github.asked()).toEqual([
      `GET ${RUNS}`,
      `GET ${RUNS}`,
      `GET ${LOGS(7)}`,
      `GET ${annotationsPathOf(7)}`,
    ]);
  });
});
