import { expect, it } from "vitest";
import { COMMIT, listed } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

it.each(["step", "change", "integration"])(
  "tells in one line that the checks at the remote were sent for the %s, at which commit and in which round",
  (purpose) => {
    const sent = { type: "ChecksSent", purpose, commit: COMMIT, round: "search-box-effect-04" };
    expect(historyLines(listed([sent]))).toEqual([
      expect.stringMatching(
        new RegExp(
          `Z {2}the checks at the remote were sent \\(${purpose}\\) at 0123456789, round search-box-effect-04$`,
        ),
      ),
    ]);
  },
);

const toldStuck = {
  type: "ChecksToldStuck",
  purpose: "change",
  commit: COMMIT,
  round: "search-box-effect-04",
  stuckJobs: ["verify", "mutation (3)"],
  jobsWaiting: 5,
  jobsRunning: 0,
};
const wentOn = { type: "StuckChecksWentOn", purpose: "change", round: "search-box-effect-04" };

const linesWithoutInstant = (...bodies: object[]) =>
  historyLines(listed(bodies)).map((line) => line.split("Z  ").at(1));

it("tells in one line that the checks at the remote were told stuck, which jobs, and how many waited and ran", () => {
  expect(linesWithoutInstant(toldStuck)).toEqual([
    "the checks at the remote were told stuck (change) at 0123456789, round search-box-effect-04, 5 jobs waited for a machine and 0 ran: verify, mutation (3)",
  ]);
  expect(linesWithoutInstant({ ...toldStuck, purpose: "step", jobsWaiting: 1, jobsRunning: 2 })).toEqual([
    "the checks at the remote were told stuck (step) at 0123456789, round search-box-effect-04, 1 job waited for a machine and 2 ran: verify, mutation (3)",
  ]);
});

it("keeps in one line, and with nothing that commands a terminal, a job whose name holds both", () => {
  expect(linesWithoutInstant({ ...toldStuck, stuckJobs: ["unit\n  tests", "\u001b[2Jverify"] })).toEqual([
    "the checks at the remote were told stuck (change) at 0123456789, round search-box-effect-04, 5 jobs waited for a machine and 0 ran: unit tests, verify",
  ]);
});

it("tells in one line that the checks told stuck went on, and in which round", () => {
  expect(linesWithoutInstant(wentOn)).toEqual([
    "the checks at the remote that were told stuck went on (change), round search-box-effect-04",
  ]);
});

it("still names who cancelled a stream whose checks were sent, told stuck or went on just before", () => {
  const sent = { type: "ChecksSent", purpose: "step", commit: COMMIT, round: "search-box-effect-04" };
  const parked = { type: "StreamParked", reason: "cancelled", detail: "Not now." };
  const [alone] = linesWithoutInstant(parked);
  expect(alone).toBeDefined();
  for (const before of [sent, toldStuck, wentOn]) {
    expect(linesWithoutInstant(before, parked).at(1)).toBe(alone);
  }
});
