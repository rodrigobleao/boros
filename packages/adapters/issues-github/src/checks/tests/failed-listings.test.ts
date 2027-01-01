import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialProgram } from "../../testing/credentials.ts";
import { COMMIT, JUDGEMENT_BEGAN_MS, RUNS, type Run, rerunOf, run } from "../../testing/judging.ts";
import { checkIn, SUITES, TRUNK_SUITE, trunkRun } from "../../testing/judging-trunk.ts";
import { API } from "../../testing/log-reading.ts";
import { REPOSITORY, shopWith } from "../../testing/shop.ts";
import { GitHubChecks } from "../checks.ts";

const folders: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const LISTING = `GET ${RUNS}`;
const LISTING_OF_SUITES = `GET ${SUITES}`;
const RERUN = `POST ${rerunOf(1)}`;
const POLL_MS = 15_000;

type Respond = (signal: AbortSignal) => Response | Promise<Response>;

const listed =
  (...check_runs: readonly Run[]): Respond =>
  () =>
    Response.json({ check_runs });
const refusedWith =
  (status: number, message: string): Respond =>
  () =>
    Response.json({ message }, { status });
const failTimes = (times: number, words = "away"): Respond[] =>
  Array.from({ length: times }, (_, index) => refusedWith(503, `${words} ${index + 1}`));
const noConnection: Respond = () => Promise.reject(new TypeError("fetch failed"));
const noAnswerInTime: Respond = (signal) =>
  new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
const cutInItsBody: Respond = () => {
  const pieces = [new TextEncoder().encode('{ "check_runs": [')];
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const piece = pieces.shift();
      if (piece) controller.enqueue(piece);
      else controller.error(new TypeError("terminated"));
    },
  });
  return new Response(body);
};

const passed = listed(run("verify", "completed", "success"));
const going = listed(run("verify", "in_progress"));

type Asked = {
  readonly answers: Readonly<Record<string, readonly Respond[]>>;
  readonly timeoutMinutes?: number;
  readonly timeoutMs?: number;
  readonly answerOfProgram?: string;
};

function gitHubThatAnswers({ answers, timeoutMinutes = 60, timeoutMs = 5_000, answerOfProgram }: Asked) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (address: unknown, init: { method: string; signal: AbortSignal }) => {
    const call = `${init.method} ${String(address).slice(API.length)}`;
    const before = calls.filter((each) => each === call).length;
    calls.push(call);
    const respond = answers[call]?.[before];
    return respond ? respond(init.signal) : Response.json({ message: "Not Found" }, { status: 404 });
  });
  const folder = mkdtempSync(join(tmpdir(), "boros-failed-listings-"));
  folders.push(folder);
  const { program } = credentialProgram(folder, "a-secret-of-the-test", answerOfProgram);
  const project = shopWith(program, {
    checks: { repository: REPOSITORY, timeoutMinutes, startTimeoutMinutes: 60 },
  });
  const pauses: number[] = [];
  let clock = JUDGEMENT_BEGAN_MS;
  const pause = async (ms: number) => {
    pauses.push(ms);
    clock += ms;
  };
  const checks = new GitHubChecks({ api: API, timeoutMs, now: () => clock, pause });
  const timesCalled = (call: string) => calls.filter((each) => each === call).length;
  return {
    judge: () => checks.judge(project, COMMIT),
    judgeTrunk: () => checks.judgeTrunk(project, COMMIT),
    calls,
    pauses,
    timesCalled,
  };
}

const pausesOf = (polls: number) => Array.from({ length: polls }, () => POLL_MS);

describe("the wait for the checks of a commit, when GitHub fails to list them", () => {
  it("ends as the good answer says that comes after 19 failed reads in a row, with one pause after each", async () => {
    const { judge, calls, pauses } = gitHubThatAnswers({
      answers: { [LISTING]: [...failTimes(19), passed] },
    });
    expect(await judge()).toStrictEqual({ kind: "passed" });
    expect(calls).toHaveLength(20);
    expect(pauses).toEqual(pausesOf(19));
  });

  it("ends at the 20th failed read in a row, with the error of that read", async () => {
    const { judge, calls, pauses } = gitHubThatAnswers({
      answers: { [LISTING]: [...failTimes(20), passed] },
    });
    await expect(judge()).rejects.toThrow(new Error(`GitHub answered 503 to ${LISTING}: away 20`));
    expect(calls).toHaveLength(20);
    expect(pauses).toEqual(pausesOf(19));
  });

  it("goes on to its outcome through any number of failed reads that good ones keep under 20 in a row, whatever those list", async () => {
    const { judge, calls } = gitHubThatAnswers({
      answers: { [LISTING]: [...failTimes(7), listed(), ...failTimes(19), going, ...failTimes(19), passed] },
    });
    expect(await judge()).toStrictEqual({ kind: "passed" });
    expect(calls).toHaveLength(48);
  });

  it.each([
    { failure: "no connection is made", respond: noConnection },
    { failure: "no answer comes in the time that a call has", respond: noAnswerInTime },
    { failure: "GitHub answers 500", respond: refusedWith(500, "Server Error") },
    { failure: "GitHub answers 502 with a page", respond: () => new Response("<html>", { status: 502 }) },
    { failure: "the answer is cut in its body", respond: cutInItsBody },
    { failure: "the answer is no JSON", respond: () => new Response("<html>") },
  ])("reads the list again after a pause when $failure", async ({ respond }) => {
    const { judge, calls, pauses } = gitHubThatAnswers({
      answers: { [LISTING]: [respond, passed] },
      timeoutMs: 50,
    });
    expect(await judge()).toStrictEqual({ kind: "passed" });
    expect(calls).toEqual([LISTING, LISTING]);
    expect(pauses).toEqual([POLL_MS]);
  });

  describe.each([{ failedBefore: 0 }, { failedBefore: 3 }])(
    "after $failedBefore failed reads",
    ({ failedBefore }) => {
      it.each([401, 403, 429, 499])("ends at once when GitHub refuses the call with %s", async (status) => {
        const { judge, calls, pauses } = gitHubThatAnswers({
          answers: { [LISTING]: [...failTimes(failedBefore), refusedWith(status, "Not for you"), passed] },
        });
        await expect(judge()).rejects.toThrow(
          new Error(`GitHub answered ${status} to ${LISTING}: Not for you`),
        );
        expect(calls).toHaveLength(failedBefore + 1);
        expect(pauses).toEqual(pausesOf(failedBefore));
      });

      it("ends at once when the answer is JSON that lists no checks", async () => {
        const { judge, calls } = gitHubThatAnswers({
          answers: {
            [LISTING]: [...failTimes(failedBefore), () => Response.json({ message: "Hi" }), passed],
          },
        });
        await expect(judge()).rejects.toThrow("check_runs");
        expect(calls).toHaveLength(failedBefore + 1);
      });
    },
  );

  it("counts the time of a check from when it was first found, through the failed reads after it", async () => {
    const { judge, pauses } = gitHubThatAnswers({
      answers: { [LISTING]: [going, ...failTimes(3), going] },
      timeoutMinutes: 1,
    });
    expect(await judge()).toMatchObject({ kind: "failed", gate: "verify" });
    expect(pauses).toEqual(pausesOf(4));
  });
});

describe("the wait for the checks of the trunk, when GitHub fails to list them", () => {
  const suites: Respond = () => Response.json({ check_suites: [trunkRun()] });
  const passedInSuite = listed(checkIn(TRUNK_SUITE, "verify"));

  it("reads both lists again when the one of the suites failed", async () => {
    const { judgeTrunk, calls, pauses } = gitHubThatAnswers({
      answers: { [LISTING_OF_SUITES]: [noConnection, suites], [LISTING]: [passedInSuite] },
    });
    expect(await judgeTrunk()).toStrictEqual({ kind: "passed" });
    expect(calls).toEqual([LISTING_OF_SUITES, LISTING_OF_SUITES, LISTING]);
    expect(pauses).toEqual([POLL_MS]);
  });

  it("counts one failed read for a poll, whichever of its two lists failed", async () => {
    const { judgeTrunk, pauses, timesCalled } = gitHubThatAnswers({
      answers: {
        [LISTING_OF_SUITES]: [...failTimes(10, "suites"), ...pausesOf(11).map(() => suites)],
        [LISTING]: [...failTimes(10, "runs"), passedInSuite],
      },
    });
    await expect(judgeTrunk()).rejects.toThrow(new Error(`GitHub answered 503 to ${LISTING}: runs 10`));
    expect([timesCalled(LISTING_OF_SUITES), timesCalled(LISTING)]).toEqual([20, 10]);
    expect(pauses).toEqual(pausesOf(19));
  });
});

describe("what is not read again while the checks of a commit are waited for", () => {
  const cancelled = run("verify", "completed", "cancelled", 1);

  it("is a call for a rerun that gets no answer: it ends the question, and is not sent twice", async () => {
    const { judge, timesCalled, pauses } = gitHubThatAnswers({
      answers: { [LISTING]: [listed(cancelled), listed(cancelled)], [RERUN]: [noConnection] },
    });
    await expect(judge()).rejects.toThrow(new Error(`GitHub gave no answer to ${RERUN}: fetch failed`));
    expect([timesCalled(LISTING), timesCalled(RERUN)]).toEqual([1, 1]);
    expect(pauses).toEqual([]);
  });

  it("is a call for a rerun that was taken: it is remembered through the failed reads after it", async () => {
    const again = run("verify", "completed", "success", 2);
    const { judge, timesCalled } = gitHubThatAnswers({
      answers: {
        [LISTING]: [listed(cancelled), ...failTimes(2), listed(cancelled), listed(cancelled, again)],
        [RERUN]: [() => Response.json({}, { status: 201 })],
      },
    });
    expect(await judge()).toStrictEqual({ kind: "passed" });
    expect([timesCalled(LISTING), timesCalled(RERUN)]).toEqual([5, 1]);
  });

  it("is the secret that the credential program did not hand over", async () => {
    const { judge, calls, pauses } = gitHubThatAnswers({
      answers: { [LISTING]: [passed] },
      answerOfProgram: "exit 1",
    });
    await expect(judge()).rejects.toThrow(
      "The credential program of the project did not hand over the secret",
    );
    expect(calls).toEqual([]);
    expect(pauses).toEqual([]);
  });
});
