import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { failed, historyOfBodies, opened, parked, planned, steps } from "../../testing/stored.ts";
import { listLossesOfEarlierRuns } from "../losses-of-step.ts";

const started = { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake" } };
const resumed = { type: "StreamResumed" };
const forecast = { costMicroUsd: 1, basis: "all_streams", streams: 1 };
const analystAsked = { type: "AnalystAsked", spentMicroUsd: 1, forecast, route: { runtime: "fake" } };
const analystSaid = { type: "AnalystSaidReplan", why: "It is too large.", usage: NO_USAGE };
const replanned = { type: "StreamReplanned", step: 0, steps, assumptions: [], usage: NO_USAGE };
const giveUp = parked("The run was lost.", "effect_failed");
const lost = (effect: string, exitCode: number, work = "run") => ({
  type: "WorkStartLost",
  work,
  effect,
  ending: { kind: "exit_code", exitCode },
});

function lossesAfter(...bodies: unknown[]): unknown[] {
  const history = historyOfBodies(
    "stream-1",
    [opened, planned(), ...bodies].map((body, index): [number, unknown] => [index + 1, body]),
  );
  return listLossesOfEarlierRuns(history).map((ending) => "exitCode" in ending && ending.exitCode);
}

describe("the losses in a row of the earlier runs of a step", () => {
  it("are none in a log that tells of no loss", () => {
    expect(lossesAfter(started, giveUp, resumed, started)).toEqual([]);
    expect(lossesAfter(started, failed, started)).toEqual([]);
  });

  it("are those of each run that left no report, the oldest first, also one told after the stream was parked", () => {
    const first = [started, lost("run-1", 1), lost("run-1", 2), giveUp, lost("run-1", 3), resumed];
    expect(lossesAfter(...first, started)).toEqual([1, 2, 3]);
    expect(lossesAfter(...first, started, lost("run-2", 4), giveUp, resumed, started)).toEqual([1, 2, 3, 4]);
  });

  it("leave out those of the run that was asked for last, which its folder tells", () => {
    expect(lossesAfter(started, lost("run-1", 1), giveUp, resumed, started, lost("run-2", 2))).toEqual([1]);
  });

  it.each([
    ["an answer", failed],
    ["the words of a run that was cancelled", { type: "WorkStopped", usage: NO_USAGE }],
    ["what a run said as it gave its place", placeGiven({ usage: NO_USAGE, base: "a".repeat(40) })],
  ])("begin again after a report: %s", (_what, report) => {
    expect(lossesAfter(started, lost("run-1", 1), report, lost("run-1", 2), started)).toEqual([]);
    expect(
      lossesAfter(started, lost("run-1", 1), report, started, lost("run-2", 2), giveUp, resumed, started),
    ).toEqual([2]);
  });

  it("go on over a run that gave its place with no report, also when it says that its cost is not known, and over a setup that could not run", () => {
    const setup = { type: "SetupCouldNotRun", step: 0, attempt: 1, gate: "install", detail: "no" };
    for (const over of [placeGiven({}), placeGiven({ usage: { ...NO_USAGE, notKnown: true } }), setup])
      expect(lossesAfter(started, lost("run-1", 1), over, started)).toEqual([1]);
  });

  it("leave out what a round of gates, a planning or an analyst lost, and go on over the analyst", () => {
    const gates = lost("run-1-setup", 7, "gates");
    const planning = lost("planning-1", 8);
    const ofAnalyst = lost("analyst-1", 9);
    const ofRun = [planning, started, lost("run-1", 1), gates, giveUp, resumed];
    expect(lossesAfter(...ofRun, analystAsked, ofAnalyst, started)).toEqual([1]);
  });

  it("leaves out what an earlier session lost when it is told after the run was asked for", () => {
    const late = lost("planning-1", 8);
    expect(lossesAfter(started, late, lost("run-1", 1), lost("run-1", 2), giveUp, resumed, started)).toEqual([
      1, 2,
    ]);
  });

  it("begin again when the step is planned again, since another step takes its place", () => {
    const ofRun = [started, lost("run-1", 1), giveUp, resumed, analystAsked, analystSaid];
    expect(lossesAfter(...ofRun, replanned, started)).toEqual([]);
  });
});

function placeGiven(left: object) {
  return { type: "PlaceGiven", step: 0, attempt: 1, agentBegan: true, ...left };
}
