import { ForgeGaveNoAnswer } from "@boros/application";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { annotationsPathOf, type Run, run, SUITES, startedAfter } from "../../testing/judging.ts";
import { trunkRun } from "../../testing/judging-trunk.ts";
import {
  cutInItsBody,
  gitHubThatAnswers,
  LISTING,
  listed,
  noAnswerInTime,
  noConnection,
  RERUN,
  type Respond,
  refusedWith,
  removePlayedGitHub,
} from "../../testing/played-listings.ts";
import { execFile, type PlayedSecret } from "../../testing/played-secrets.ts";
import { REPOSITORY } from "../../testing/shop.ts";

vi.mock("node:child_process", async (actual) => ({
  ...(await actual<object>()),
  execFile: (await import("../../testing/played-secrets.ts")).execFile,
}));

beforeEach(() => {
  execFile.mockReset();
});
afterEach(removePlayedGitHub);

const MANY = 40;
const always = (respond: Respond): Respond[] => Array.from({ length: MANY }, () => respond);
const inTrunk = (each: Run): Run => ({ ...each, check_suite: { id: 1 } });

const LOG_OF = (id: number) => `GET /repos/${REPOSITORY}/actions/jobs/${id}/logs`;
const BLOB_OF = (id: number) => `GET /blob/${id}?sig=a-signature`;
const ANNOTATIONS_OF = (id: number) => `GET ${annotationsPathOf(id)}`;
const SEEN = (id: number) => `https://github.com/${REPOSITORY}/runs/${id}`;
const TIME_LIMIT = "The job has exceeded the maximum execution time of 10m0s";
const NOTHING_OF_TIME = "##[error]The operation was canceled.\n";

const failed = (name: string, id: number) => run(name, "completed", "failure", id);
const cancelled = (name: string, id: number) => run(name, "completed", "cancelled", id);

const pointTo =
  (id: number): Respond =>
  () =>
    new Response(null, { status: 302, headers: { location: `/blob/${id}?sig=a-signature` } });
const handOver =
  (text: string): Respond =>
  () =>
    new Response(text);
const logOf = (id: number, text: string) => ({
  [LOG_OF(id)]: always(pointTo(id)),
  [BLOB_OF(id)]: always(handOver(text)),
});
const neverEnding: Respond = (signal) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("3 tests failed\n"));
        signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
      },
    }),
  );

const SILENCES: { how: string; respond: Respond; why: RegExp }[] = [
  { how: "has no connection", respond: noConnection, why: /gave no answer|download failed/ },
  { how: "does not answer in time", respond: noAnswerInTime, why: /the time to read it ran out/ },
  { how: "answers 500", respond: refusedWith(500, "Away"), why: /answered (with )?500/ },
  { how: "answers 502", respond: refusedWith(502, "Away"), why: /answered (with )?502/ },
  { how: "answers 429", respond: refusedWith(429, "Slow down"), why: /answered (with )?429/ },
  {
    how: "answers 403 for a limit",
    respond: refusedWith(403, "You have exceeded a secondary rate limit"),
    why: /answered (with )?403/,
  },
];
const SILENT_LOGS = [
  ...SILENCES.map(({ how, respond, why }) => ({
    where: `GitHub ${how}`,
    why,
    log: (id: number) => ({ [LOG_OF(id)]: always(respond) }),
  })),
  ...SILENCES.map(({ how, respond, why }) => ({
    where: `the place of the log ${how}`,
    why,
    log: (id: number) => ({ [LOG_OF(id)]: always(pointTo(id)), [BLOB_OF(id)]: always(respond) }),
  })),
  {
    where: "the log is cut in the middle",
    why: /its download broke off in the middle/,
    log: (id: number) => ({ [LOG_OF(id)]: always(pointTo(id)), [BLOB_OF(id)]: always(cutInItsBody) }),
  },
  {
    where: "the log does not end in time",
    why: /the time to read it ran out/,
    log: (id: number) => ({ [LOG_OF(id)]: always(pointTo(id)), [BLOB_OF(id)]: always(neverEnding) }),
  },
];

const QUESTIONS = ["judge", "judgeTrunk"] as const;

function gitHubWith(runs: readonly Run[], answers: Readonly<Record<string, readonly Respond[]>>) {
  return gitHubThatAnswers({
    answers: {
      [`GET ${SUITES}`]: always(() => Response.json({ check_suites: [trunkRun()] })),
      [LISTING]: always(listed(...runs.map(inTrunk))),
      ...answers,
    },
    secrets: Array.from({ length: MANY }, (): PlayedSecret => "comes"),
    timeoutMinutes: 10,
    startTimeoutMinutes: 1,
    timeoutMs: 50,
  });
}

async function silenceOf(judging: Promise<unknown>): Promise<string> {
  const failure: unknown = await judging.catch((thrown: unknown) => thrown);
  expect(failure).toBeInstanceOf(ForgeGaveNoAnswer);
  expect(String(failure)).not.toMatch(/blob|sig=|a-signature/);
  return String(failure);
}

describe.each(QUESTIONS)("a log that %s needs and nobody gave an answer about", (question) => {
  describe.each(SILENT_LOGS)("as $where", ({ log, why }) => {
    it("ends the question as a silence when its check alone failed", async () => {
      const github = gitHubWith([failed("mutation", 5)], log(5));
      const told = await silenceOf(github[question]());
      expect(told).toMatch(why);
      expect(told).toContain(LOG_OF(5));
      expect(github.pauses).toEqual([]);
    });

    it("is named beside a check that refused the work, which is answered at once", async () => {
      const runs = [failed("mutation", 5), failed("verify", 7)];
      const github = gitHubWith(runs, { ...log(5), ...logOf(7, "3 tests failed\n") });
      expect(await github[question]()).toEqual({
        kind: "failed",
        gate: "verify",
        detail: `The check verify at the remote ended as failure. ${SEEN(7)}\nThe end of what it printed:\n3 tests failed\n\nThese checks did not end well either: mutation (failure).`,
      });
      expect(github.pauses).toEqual([]);
    });

    it("is named beside a check past its time, which is answered at once", async () => {
      const slow = startedAfter(-10, run("verify", "in_progress", null, 7));
      const github = gitHubWith([failed("mutation", 5), slow], log(5));
      expect(await github[question]()).toEqual({
        kind: "failed",
        gate: "verify",
        detail:
          "The check verify at the remote did not end in 10 minutes.\nThese checks did not end well either: mutation (failure).",
      });
      expect(github.pauses).toEqual([]);
    });

    it("has no check that GitHub ended run again, whatever its annotations leave out", async () => {
      const github = gitHubWith([cancelled("verify", 1)], {
        ...log(1),
        [ANNOTATIONS_OF(1)]: always(() => Response.json([{ message: "Canceled." }])),
      });
      expect(await silenceOf(github[question]())).toMatch(why);
      expect(github.timesCalled(RERUN)).toBe(0);
    });
  });
});

describe("a silence among checks that decide nothing", () => {
  const silentLog = (id: number) => ({ [LOG_OF(id)]: always(noConnection) });
  const COULD_NOT_TELL = "The mutation gate could tell nothing about this change.\n";

  it("is told before a check that was not started in its time, which the log might have outweighed", async () => {
    const github = gitHubWith([failed("mutation", 5), run("zip", "queued", null, 7)], silentLog(5));
    expect(await silenceOf(github.judge())).toContain(LOG_OF(5));
    expect(github.pauses).toHaveLength(4);
  });

  it.each([
    { beside: "a failed check that could tell nothing", log: logOf(3, COULD_NOT_TELL) },
    { beside: "a failed check whose log was refused", log: { [LOG_OF(3)]: always(refusedWith(403, "No")) } },
  ])("is told before $beside", async ({ log }) => {
    const ofFailed = gitHubWith([failed("audit", 3), failed("mutation", 5)], { ...log, ...silentLog(5) });
    expect(await silenceOf(ofFailed.judge())).toContain(LOG_OF(5));
    const ofEnded = gitHubWith([failed("audit", 3), cancelled("verify", 1)], { ...log, ...silentLog(1) });
    expect(await silenceOf(ofEnded.judge())).toContain(LOG_OF(1));
    expect(ofEnded.timesCalled(RERUN)).toBe(0);
  });

  it("is named after a refused log, beside a check that refused the work or that was ended for its time", async () => {
    const runs = [failed("audit", 3), failed("build", 5)];
    const logs = { [LOG_OF(3)]: always(refusedWith(403, "No")), ...silentLog(5) };
    const named = "These checks did not end well either: audit (failure), build (failure).";
    const refused = gitHubWith([...runs, failed("verify", 7)], { ...logs, ...logOf(7, "3 tests failed\n") });
    expect(await refused.judge()).toMatchObject({ gate: "verify", detail: expect.stringContaining(named) });
    const ended = gitHubWith([...runs, cancelled("verify", 7)], {
      ...logs,
      ...logOf(7, `##[error]${TIME_LIMIT}\n`),
    });
    expect(await ended.judge()).toMatchObject({ gate: "verify", detail: expect.stringContaining(named) });
  });

  it("ends the question at once while the workflow run of the trunk goes on, and does not pass for an answered look", async () => {
    const github = gitHubWith([cancelled("verify", 1)], {
      ...silentLog(1),
      [`GET ${SUITES}`]: always(() => Response.json({ check_suites: [trunkRun("in_progress")] })),
    });
    expect(await silenceOf(github.judgeTrunk())).toContain(LOG_OF(1));
    expect(github.pauses).toEqual([]);
  });

  it("leaves out no check that GitHub ended for its time, which is answered at once", async () => {
    const runs = [cancelled("audit", 1), failed("mutation", 5), cancelled("verify", 7)];
    const github = gitHubWith(runs, {
      ...silentLog(1),
      ...silentLog(5),
      ...logOf(7, `##[error]${TIME_LIMIT}\n`),
    });
    expect(await github.judge()).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as cancelled. ${SEEN(7)}\nThe end of what it printed:\n##[error]${TIME_LIMIT}\n\nThese checks did not end well either: mutation (failure), audit (cancelled).`,
      certain: false,
    });
  });

  it("is the first of them when several were met, and nothing is run again", async () => {
    const runs = [cancelled("audit", 1), cancelled("verify", 7)];
    const github = gitHubWith(runs, { ...silentLog(1), ...silentLog(7) });
    expect(await silenceOf(github.judge())).toContain(LOG_OF(1));
    expect(github.timesCalled(RERUN)).toBe(0);
  });
});

describe.each(QUESTIONS)("the annotations of a check that GitHub ended, as %s reads them", (question) => {
  it.each([...SILENCES, { how: "cuts its answer", respond: cutInItsBody }])(
    "end the question as a silence, with nothing run again, when GitHub $how",
    async ({ respond }) => {
      const github = gitHubWith([cancelled("verify", 1)], {
        ...logOf(1, NOTHING_OF_TIME),
        [ANNOTATIONS_OF(1)]: always(respond),
      });
      expect(await silenceOf(github[question]())).toContain(ANNOTATIONS_OF(1));
      expect(github.timesCalled(RERUN)).toBe(0);
    },
  );

  it.each([401, 403, 404])("say that there are none when GitHub refuses them with %i", async (status) => {
    const first = cancelled("verify", 1);
    const again = run("verify", "completed", "success", 2);
    const github = gitHubWith([first], {
      [LISTING]: [listed(inTrunk(first)), listed(inTrunk(first), inTrunk(again))],
      ...logOf(1, NOTHING_OF_TIME),
      [ANNOTATIONS_OF(1)]: always(refusedWith(status, "No")),
      [RERUN]: always(() => Response.json({}, { status: 201 })),
    });
    expect(await github[question]()).toEqual({ kind: "passed" });
    expect(github.timesCalled(RERUN)).toBe(1);
  });
});

describe.each(QUESTIONS)("a question asked by %s again after a silence", (question) => {
  const first = cancelled("verify", 1);

  it("asks for one run in all when GitHub took the call for it and its answer was lost", async () => {
    const going = run("verify", "in_progress", null, 2);
    const passed = run("verify", "completed", "success", 2);
    const github = gitHubWith([first], {
      [LISTING]: [
        listed(inTrunk(first)),
        listed(inTrunk(first), inTrunk(going)),
        listed(inTrunk(first), inTrunk(passed)),
      ],
      [RERUN]: always(noAnswerInTime),
    });
    expect(await silenceOf(github[question]())).toContain(RERUN);
    expect(await github[question]()).toEqual({ kind: "passed" });
    expect(github.timesCalled(RERUN)).toBe(1);
  });

  it("is judged as it would have been, by the log and then by the annotations that came at last", async () => {
    const github = gitHubWith([first], {
      [LOG_OF(1)]: [noConnection, refusedWith(503, "Away"), ...always(pointTo(1))],
      [BLOB_OF(1)]: [cutInItsBody, ...always(handOver(NOTHING_OF_TIME))],
      [ANNOTATIONS_OF(1)]: [
        ...Array.from({ length: 3 }, () => () => Response.json([])),
        noConnection,
        () => Response.json([{ message: TIME_LIMIT }]),
      ],
    });
    for (const asked of [LOG_OF(1), LOG_OF(1), LOG_OF(1), ANNOTATIONS_OF(1)])
      expect(await silenceOf(github[question]())).toContain(asked);
    expect(await github[question]()).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as cancelled. ${SEEN(1)}\nThe end of what it printed:\n${NOTHING_OF_TIME}\nGitHub says of it: ${TIME_LIMIT}`,
      certain: false,
    });
    expect(github.timesCalled(RERUN)).toBe(0);
  });
});
