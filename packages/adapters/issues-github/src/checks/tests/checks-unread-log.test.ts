import { ForgeGaveNoAnswer } from "@boros/application";
import { afterEach, describe, expect, it } from "vitest";
import type { FakeAnswer } from "../../testing/fake-github.ts";
import {
  annotationsAt,
  COMMIT,
  checksOf,
  logAt,
  logThatBreaksOffAt,
  PARTS_OF_LOG_ADDRESS,
  RUNS,
  rerunOf,
  run,
  SUITES,
} from "../../testing/judging.ts";
import { checkIn, TRUNK_SUITE, trunkChecksOf, trunkRun } from "../../testing/judging-trunk.ts";
import { REPOSITORY, type Stage, stages } from "../../testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

const LOGS = (id: number) => `/repos/${REPOSITORY}/actions/jobs/${id}/logs`;
const SEEN = (id: number) => `https://github.com/${REPOSITORY}/runs/${id}`;
const NOT_JUDGED = `The checks at the remote did not judge the commit ${COMMIT}:`;
const TIME_LIMIT = "The job has exceeded the maximum execution time of 10m0s";
const COULD_NOT_TELL = "The mutation gate could tell nothing about this change.\n";

const failed = (name: string, id: number) => run(name, "completed", "failure", id);
const cancelled = (name: string, id: number) => run(name, "completed", "cancelled", id);
const passed = (name: string, id: number) => run(name, "completed", "success", id);

const unread = (name: string, id: number, why: string) =>
  new Error(
    `${NOT_JUDGED} the check ${name} ended as failure, and its log could not be read: ${why}. ${SEEN(id)}`,
  );

const silentAbout = (id: number, why: string) =>
  new Error(`GitHub did not hand over the log that GET ${LOGS(id)} asks for: ${why}`);

async function expectSilence(judging: Promise<unknown>, id: number, why: string): Promise<void> {
  const failure: unknown = await judging.catch((thrown: unknown) => thrown);
  expect(failure).toBeInstanceOf(ForgeGaveNoAnswer);
  expect(failure).toEqual(silentAbout(id, why));
}

const pointedTo = (address: string, there: FakeAnswer): Record<string, FakeAnswer> => ({
  [LOGS(5)]: { status: 302, headers: { location: address } },
  [address]: there,
});

const SIGNED = "/blob/5?sig=a-signature";
const silentAtRedirect = { [LOGS(5)]: { status: 502, body: "<html>Bad gateway</html>" } };

describe("a check that refused the work, and whose log could not be had", () => {
  it.each<{ how: string; answers: Record<string, FakeAnswer>; why: string }>([
    { how: "fails at the redirect", answers: silentAtRedirect, why: "GitHub answered 502" },
    { how: "is never answered", answers: { [LOGS(5)]: "silence" }, why: "the time to read it ran out" },
    {
      how: "is never answered where it is",
      answers: pointedTo(SIGNED, "silence"),
      why: "the time to read it ran out",
    },
    {
      how: "breaks off in the middle",
      answers: logThatBreaksOffAt(5, "3 tests failed\n"),
      why: "its download broke off in the middle",
    },
    {
      how: "does not end in time",
      answers: pointedTo(SIGNED, { status: 200, body: "3 tests failed\n", neverEnds: true }),
      why: "the time to read it ran out",
    },
  ])(
    "refuses nothing when nobody answers, as when the log $how: the question ends as a silence",
    async ({ answers, why }) => {
      const opened = await stage.open();
      const runs = [passed("lint", 2), failed("mutation", 5)];
      const { checks, project, changed } = checksOf(opened, [runs], answers);

      await expectSilence(checks.judge(project, COMMIT), 5, why);
      expect(changed()).toEqual([]);
    },
  );

  it.each<{ how: string; answers: Record<string, FakeAnswer>; why: string }>([
    {
      how: "is refused where it is",
      answers: pointedTo(SIGNED, { status: 403, body: `no right to ${SIGNED}` }),
      why: "its download was answered with 403",
    },
    {
      how: "is said to be somewhere else again",
      answers: {
        ...pointedTo(SIGNED, { status: 302, headers: { location: "/blob/elsewhere" } }),
        "/blob/elsewhere": { status: 200, body: "a log from somewhere else" },
      },
      why: "its download failed",
    },
  ])("refuses nothing when the log $how: the question fails and says why", async ({ answers, why }) => {
    const opened = await stage.open();
    const { checks, project, changed } = checksOf(
      opened,
      [[passed("lint", 2), failed("mutation", 5)]],
      answers,
    );

    const failure: unknown = await checks.judge(project, COMMIT).catch((thrown: unknown) => thrown);
    expect(failure).toEqual(unread("mutation", 5, why));
    expect(String(failure)).not.toMatch(PARTS_OF_LOG_ADDRESS);
    expect(changed()).toEqual([]);
  });

  it.each([
    { said: "that the work is wrong", log: "3 tests failed\n" },
    { said: "that it could tell nothing", log: COULD_NOT_TELL },
  ])("is judged by the same run when it is asked again and the log says $said", async ({ log }) => {
    const opened = await stage.open();
    const { github } = opened;
    const { checks, project, changed } = checksOf(opened, [[failed("mutation", 5)]], logAt(5, log));
    const answerWithLog = github.answer;
    github.answer = (call) =>
      call.path === LOGS(5) ? { status: 502, body: "Bad gateway" } : answerWithLog(call);
    await expectSilence(checks.judge(project, COMMIT), 5, "GitHub answered 502");

    github.answer = answerWithLog;
    const again = checks.judge(project, COMMIT);
    if (log === COULD_NOT_TELL) await expect(again).rejects.toThrow("ran and could tell nothing");
    else
      expect(await again).toEqual({
        kind: "failed",
        gate: "mutation",
        detail: `The check mutation at the remote ended as failure. ${SEEN(5)}\nThe end of what it printed:\n${log}`,
      });
    expect(changed()).toEqual([]);
    expect(github.asked()).toEqual([
      `GET ${SUITES}`,
      `GET ${RUNS}`,
      `GET ${LOGS(5)}`,
      `GET ${SUITES}`,
      `GET ${RUNS}`,
      `GET ${LOGS(5)}`,
      "GET /blob/5",
    ]);
  });

  it("is not run again, nor is a check beside it that GitHub ended", async () => {
    const opened = await stage.open();
    const runs = [failed("mutation", 5), cancelled("verify", 7)];
    const { checks, project, changed } = checksOf(opened, [runs], silentAtRedirect);

    await expectSilence(checks.judge(project, COMMIT), 5, "GitHub answered 502");
    expect(changed()).toEqual([]);
  });
});

describe("a check whose log could not be read, beside another that refused the work", () => {
  const judged = async (
    opened: Stage,
    runs: Parameters<typeof checksOf>[1],
    more: Record<string, FakeAnswer>,
  ) => {
    const { checks, project, changed } = checksOf(opened, runs, { ...silentAtRedirect, ...more });
    const outcome = await checks.judge(project, COMMIT);
    expect(JSON.stringify(outcome)).not.toMatch(PARTS_OF_LOG_ADDRESS);
    expect(changed()).toEqual([]);
    return outcome;
  };

  it("is named beside it, and the refusal whose log was read is answered at once", async () => {
    const runs = [failed("audit", 3), failed("mutation", 5), failed("verify", 7), cancelled("zip", 9)];
    expect(
      await judged(await stage.open(), [runs], {
        ...logAt(3, COULD_NOT_TELL),
        ...logAt(7, "3 tests failed\n"),
      }),
    ).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as failure. ${SEEN(7)}\nThe end of what it printed:\n3 tests failed\n\nThese checks did not end well either: audit (failure), mutation (failure), zip (cancelled).`,
    });
  });

  it("is named beside one that has no log at GitHub, which refuses the work as ever", async () => {
    expect(await judged(await stage.open(), [[failed("mutation", 5), failed("verify", 7)]], {})).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as failure. ${SEEN(7)}\nThese checks did not end well either: mutation (failure).`,
    });
  });

  it("is named beside one that did not end in the time of the project", async () => {
    const runs = [failed("mutation", 5), run("verify", "in_progress", null, 7)];
    expect(await judged(await stage.open(), [runs], {})).toEqual({
      kind: "failed",
      gate: "verify",
      detail:
        "The check verify at the remote did not end in 10 minutes.\nThese checks did not end well either: mutation (failure).",
    });
  });

  it("is named beside one that GitHub ended at its time limit", async () => {
    const runs = [failed("mutation", 5), cancelled("verify", 7), cancelled("zip", 9)];
    expect(await judged(await stage.open(), [runs], annotationsAt(7, [TIME_LIMIT]))).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as cancelled. ${SEEN(7)}\nGitHub says of it: ${TIME_LIMIT}\nThese checks did not end well either: mutation (failure), zip (cancelled).`,
      certain: false,
    });
  });
});

describe("a check that GitHub ended, and whose log could not be read", () => {
  it.each([
    { how: "is refused at the redirect", answers: { [LOGS(7)]: { status: 403 } } },
    { how: "is refused with 401", answers: { [LOGS(7)]: { status: 401 } } },
  ])("is run again, as one whose log says nothing of its time, when the log $how", async ({ answers }) => {
    const first = cancelled("verify", 7);
    const { checks, project, changed } = checksOf(await stage.open(), [[first]], answers, {
      again: { 7: [[first, passed("verify", 8)]] },
    });

    expect(await checks.judge(project, COMMIT)).toEqual({ kind: "passed" });
    expect(changed()).toEqual([`POST ${rerunOf(7)}`]);
  });

  it.each([
    { how: "fails at the redirect", answers: { [LOGS(7)]: { status: 502 } }, why: "GitHub answered 502" },
    {
      how: "breaks off in the middle",
      answers: logThatBreaksOffAt(7, "41 tests passed\n"),
      why: "its download broke off in the middle",
    },
  ])(
    "is not run again, since the log may name its time limit, when the log $how",
    async ({ answers, why }) => {
      const { checks, project, changed } = checksOf(
        await stage.open(),
        [[cancelled("verify", 7)]],
        { ...answers, ...annotationsAt(7, ["Canceled."]) },
        { again: { 7: [[passed("verify", 8)]] } },
      );

      await expectSilence(checks.judge(project, COMMIT), 7, why);
      expect(changed()).toEqual([]);
    },
  );
});

describe("a check of the trunk whose log could not be had", () => {
  const moment = { suites: [trunkRun()], runs: [checkIn(TRUNK_SUITE, "mutation", "failure", 5)] };

  it("leaves the question about the trunk without an answer when nobody gives one", async () => {
    const { checks, project } = trunkChecksOf(await stage.open(), [moment], silentAtRedirect);
    await expectSilence(checks.judgeTrunk(project, COMMIT), 5, "GitHub answered 502");
  });

  it("leaves the trunk without a judgement, and says why, when GitHub refuses it", async () => {
    const refused = { [LOGS(5)]: { status: 403 } };
    const { checks, project } = trunkChecksOf(await stage.open(), [moment], refused);
    await expect(checks.judgeTrunk(project, COMMIT)).rejects.toThrow(
      unread("mutation", 5, "GitHub answered 403"),
    );
  });
});
