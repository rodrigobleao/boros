import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkIn, TRUNK_SUITE, trunkRun } from "../../testing/judging-trunk.ts";
import {
  failTimes,
  gitHubThatAnswers,
  LISTING,
  LISTING_OF_SUITES,
  listed,
  passed,
  pausesOf,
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
    expect(calls).toEqual([LISTING_OF_SUITES, LISTING]);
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
      const { judge, pauses, timesCalled } = gitHubThatAnswers({
        answers: { [LISTING]: [...failTimes(listings), passed] },
        secrets: [...secrets, "comes"],
      });
      await expect(judge()).rejects.toThrow(new Error(error));
      expect(timesCalled(LISTING)).toBe(listings);
      expect(pauses).toEqual(pausesOf(19));
    },
  );

  it("ends with the verdict that comes after 19 secrets and listings that failed in turns", async () => {
    const { judge, pauses, timesCalled } = gitHubThatAnswers({
      answers: { [LISTING]: [...failTimes(9), passed] },
      secrets: [...inTurns<PlayedSecret, PlayedSecret>(19, "cut", "comes"), "comes"],
    });
    expect(await judge()).toStrictEqual({ kind: "passed" });
    expect(timesCalled(LISTING)).toBe(10);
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
