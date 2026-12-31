import { describe, expect, it } from "vitest";
import { NO_USAGE } from "../plan/run.ts";
import { isWaitingForLastWord } from "../state/decision.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { cancel, planned, ran, start, told } from "../testing/telling.ts";

const givePlace = { type: "GivePlace" };
const cutShort = {
  type: "ReportPlan",
  ask: 0,
  outcome: { kind: "failed", why: "The run was stopped." },
  usage: { ...NO_USAGE, turns: 1 },
};
const running = told(TEST_POLICY, planned(TEST_POLICY), start).after;
const planning = told(TEST_POLICY, ABSENT, { type: "OpenStream", intent: "Sell books" }, start).after;
const after = (state: StreamState, ...commands: object[]) => told(TEST_POLICY, state, ...commands).after;

describe("a stream that waits only for the last word of its work", () => {
  it.each([
    ["was told to stop", after(running, cancel)],
    ["was told to stop while it gave its place", after(running, givePlace, cancel)],
    ["has a run told to give its place", after(running, givePlace)],
    ["has a planning told to give its place", after(planning, givePlace)],
  ])("is one that %s", (_how, state) => {
    expect(isWaitingForLastWord(state)).toBe(true);
  });

  it.each([
    ["does not exist", ABSENT],
    ["waits to start", planned(TEST_POLICY)],
    ["runs", running],
    ["is planned", planning],
    ["waits for its gates after its run ended by itself", after(running, givePlace, ran)],
    ["gave the place of its planning", after(planning, givePlace, cutShort)],
    ["is parked", after(planned(TEST_POLICY), cancel)],
  ])("is not one that %s", (_how, state) => {
    expect(isWaitingForLastWord(state)).toBe(false);
  });
});
