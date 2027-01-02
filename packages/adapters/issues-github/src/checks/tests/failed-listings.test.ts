import { ForgeGaveNoAnswer } from "@boros/application";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../../testing/judging.ts";
import { checkIn, TRUNK_SUITE, trunkRun } from "../../testing/judging-trunk.ts";
import {
  cutInItsBody,
  failTimes,
  gitHubThatAnswers,
  going,
  LISTING,
  LISTING_OF_SUITES,
  listed,
  noAnswerInTime,
  noConnection,
  POLL_MS,
  passed,
  pausesOf,
  RERUN,
  type Respond,
  refusedWith,
  removePlayedGitHub,
} from "../../testing/played-listings.ts";
import { execFile, type PlayedSecret } from "../../testing/played-secrets.ts";

vi.mock("node:child_process", async (actual) => ({
  ...(await actual<object>()),
  execFile: (await import("../../testing/played-secrets.ts")).execFile,
}));

beforeEach(async () => {
  const real = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  execFile.mockReset().mockImplementation(real.execFile);
});

afterEach(removePlayedGitHub);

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
    const judging = judge();
    await expect(judging).rejects.toThrow(new Error(`GitHub answered 503 to ${LISTING}: away 20`));
    await expect(judging).rejects.toBeInstanceOf(ForgeGaveNoAnswer);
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
    { failure: "GitHub answers 429", respond: refusedWith(429, "Slow down") },
    { failure: "GitHub answers 403 for a limit", respond: refusedWith(403, "API rate limit exceeded") },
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
      it.each([301, 401, 403, 499])("ends at once when GitHub refuses the call with %s", async (status) => {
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

const NOT_IN_TIME =
  "The credential program of the project did not hand over the secret of github.com: it did not answer in time.";

const inTurns = <One, Other>(times: number, one: One, other: Other): (One | Other)[] =>
  Array.from({ length: times }, (_, index) => (index % 2 === 0 ? one : other));

describe("the wait for the checks of a commit, when the secret does not come in time", () => {
  it.each<{ how: string; cut: PlayedSecret }>([
    { how: "before its output was read", cut: "cut" },
    { how: "after it closed its output", cut: "cutAfterItsOutput" },
    { how: "after it ended, with its output held", cut: "cutAfterItsExit" },
  ])("ends with the verdict of the one listing when the program is cut twice $how", async ({ cut }) => {
    const { judge, calls, pauses } = gitHubThatAnswers({
      answers: { [LISTING]: [passed] },
      secrets: [cut, cut, "comes"],
    });
    expect(await judge()).toStrictEqual({ kind: "passed" });
    expect(calls).toEqual([LISTING]);
    expect(pauses).toEqual(pausesOf(2));
  });

  it("reads the secret again for the checks of the trunk too", async () => {
    const { judgeTrunk, calls, pauses } = gitHubThatAnswers({
      answers: {
        [LISTING_OF_SUITES]: [() => Response.json({ check_suites: [trunkRun()] })],
        [LISTING]: [listed(checkIn(TRUNK_SUITE, "verify"))],
      },
      secrets: ["cut", "cut", "comes"],
    });
    expect(await judgeTrunk()).toStrictEqual({ kind: "passed" });
    expect(calls).toEqual([LISTING_OF_SUITES, LISTING]);
    expect(pauses).toEqual(pausesOf(2));
  });

  it.each<{ last: string; secrets: PlayedSecret[]; listings: number; error: string }>([
    {
      last: "listing",
      secrets: inTurns(20, "cut", "comes"),
      listings: 10,
      error: `GitHub answered 503 to ${LISTING}: away 10`,
    },
    { last: "secret", secrets: inTurns(20, "comes", "cut"), listings: 10, error: NOT_IN_TIME },
    { last: "secret of 20", secrets: inTurns(20, "cut", "cut"), listings: 0, error: NOT_IN_TIME },
  ])(
    "ends at the 20th failed read in a row, with the error of the $last, when secrets and listings fail",
    async ({ secrets, listings, error }) => {
      const { judge, calls, pauses } = gitHubThatAnswers({
        answers: { [LISTING]: [...failTimes(listings), passed] },
        secrets: [...secrets, "comes"],
      });
      await expect(judge()).rejects.toThrow(new Error(error));
      expect(calls).toHaveLength(listings);
      expect(pauses).toEqual(pausesOf(19));
    },
  );

  it("ends with the verdict that comes after 19 secrets and listings that failed in turns", async () => {
    const { judge, calls, pauses } = gitHubThatAnswers({
      answers: { [LISTING]: [...failTimes(9), passed] },
      secrets: [...inTurns<PlayedSecret, PlayedSecret>(19, "cut", "comes"), "comes"],
    });
    expect(await judge()).toStrictEqual({ kind: "passed" });
    expect(calls).toHaveLength(10);
    expect(pauses).toEqual(pausesOf(19));
  });

  it.each([
    { given: "the limit it is given", limit: { credentialTimeoutMs: 250 }, timeout: 250 },
    { given: "ten seconds when it is given none", limit: {}, timeout: 10_000 },
  ])("gives the credential program $given", async ({ limit, timeout }) => {
    const { judge } = gitHubThatAnswers({
      answers: { [LISTING]: [passed] },
      secrets: ["comes"],
      ...limit,
    });
    await judge();
    expect(execFile).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      ["get"],
      expect.objectContaining({ timeout }),
      expect.any(Function),
    );
  });
});

describe("what is not read again while the checks of a commit are waited for", () => {
  const cancelled = run("verify", "completed", "cancelled", 1);

  it("is a call for a rerun that gets no answer: it ends the question, and is not sent twice", async () => {
    const { judge, timesCalled, pauses } = gitHubThatAnswers({
      answers: { [LISTING]: [listed(cancelled), listed(cancelled)], [RERUN]: [noConnection] },
    });
    const judging = judge();
    await expect(judging).rejects.toThrow(new Error(`GitHub gave no answer to ${RERUN}: fetch failed`));
    await expect(judging).rejects.toBeInstanceOf(ForgeGaveNoAnswer);
    expect([timesCalled(LISTING), timesCalled(RERUN)]).toEqual([1, 1]);
    expect(pauses).toEqual([]);
  });

  it.each<{ body: string; taken: Respond }>([
    { body: "came whole", taken: () => Response.json({}, { status: 201 }) },
    { body: "was cut", taken: cutInItsBody },
  ])(
    "is a call for a rerun that was taken, when its body $body: it is remembered through the failed reads after it",
    async ({ taken }) => {
      const again = run("verify", "completed", "success", 2);
      const { judge, timesCalled } = gitHubThatAnswers({
        answers: {
          [LISTING]: [listed(cancelled), ...failTimes(2), listed(cancelled), listed(cancelled, again)],
          [RERUN]: [taken],
        },
      });
      expect(await judge()).toStrictEqual({ kind: "passed" });
      expect([timesCalled(LISTING), timesCalled(RERUN)]).toEqual([5, 1]);
    },
  );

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

  describe.each<{ before: string; secretsBefore: PlayedSecret[]; listings: number }>([
    { before: "at the first look", secretsBefore: [], listings: 0 },
    { before: "after failed reads", secretsBefore: ["cut", "comes", "cut"], listings: 1 },
  ])("$before", ({ secretsBefore, listings }) => {
    it.each<{ secret: PlayedSecret; error: string }>([
      {
        secret: "none",
        error: "The credential program of the project answered with no secret for github.com.",
      },
      {
        secret: "failed",
        error:
          "The credential program of the project did not hand over the secret of github.com: it failed, or took too long.",
      },
    ])("is the secret of a program that ended with $secret", async ({ secret, error }) => {
      const { judge, calls, pauses } = gitHubThatAnswers({
        answers: { [LISTING]: [...failTimes(listings), passed] },
        secrets: [...secretsBefore, secret, "comes"],
      });
      await expect(judge()).rejects.toThrow(new Error(error));
      expect(calls).toHaveLength(listings);
      expect(pauses).toEqual(pausesOf(secretsBefore.length));
    });
  });
});
