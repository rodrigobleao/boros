import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NO_USAGE } from "../plan/run.ts";
import type { Policy } from "../policy/policy.ts";
import { type Progress, progressWithoutStatusFields } from "../state/progress.ts";
import { isInFlight, isWaitingAfterGivingPlace, type StreamState } from "../state/state.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { effectsOfTurn, told } from "../testing/telling.ts";
import { apply, askOf, walk, walkFrom } from "../testing/walk.ts";

const SAME_WALKS_EVERY_TIME = { numRuns: 200, seed: 1 };
const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const givePlace = { type: "GivePlace" };
const start = { type: "StartWork" };
const usage = { ...NO_USAGE, turns: 1, costMicroUsd: 40_000 };
const report = { type: "ReportRun", ask: 0, usage };
const failure = { type: "ReportEffectFailure", ask: 0, why: "The run left no report." };

const LAST_WORDS = [
  { word: { ...report, outcome: { kind: "failed", why: "Stopped." } }, cost: 40_000, began: true },
  { word: { ...report, outcome: { kind: "past_limit", why: "Late." } }, cost: 40_000, began: true },
  { word: failure, cost: 0, began: true },
  { word: { ...failure, agentNotBegun: true }, cost: 0, began: false },
  {
    word: {
      ...report,
      usage: NO_USAGE,
      outcome: { kind: "setup_could_not_run", gate: "install", detail: "Ended." },
    },
    cost: 0,
    began: false,
  },
  {
    word: { ...report, usage: { ...usage, turns: 0 }, outcome: { kind: "failed", why: "Stopped." } },
    cost: 40_000,
    began: false,
  },
] as const;
const cuts = fc.array(fc.constantFrom(...LAST_WORDS), { minLength: 1, maxLength: 3 });

type Running = Extract<StreamState, { status: "running" }>;
type Cut = (typeof LAST_WORDS)[number];

function readWhatCutMayNotTouch(state: Progress) {
  const {
    ask: _ask,
    spentMicroUsd: _spent,
    interrupted: _interrupted,
    otherHolds: _otherHolds,
    ...kept
  } = progressWithoutStatusFields(state);
  return kept;
}

function startAndGivePlace(running: Running, words: readonly Cut[], limits: Policy): StreamState {
  let state: StreamState = running;
  for (const [index, { word }] of words.entries()) {
    if (index > 0) state = told(limits, state, start).after;
    const before = state;
    const order = told(limits, state, givePlace, givePlace);
    expect(order.after.status).toBe("running");
    expect(isInFlight(order.after)).toBe(true);
    expect(askOf(order.after)).toBe(askOf(before));
    const given = told(limits, order.after, word);
    expect(given.events.map(({ type }) => type)).toEqual(["PlaceGiven"]);
    expect(effectsOfTurn(given)).toEqual([]);
    state = given.after;
    expect(isWaitingAfterGivingPlace(state)).toBe(true);
  }
  return state;
}

async function eachRunOfTheWalks(
  check: (running: Running, words: readonly Cut[], limits: Policy, laterPicks: readonly number[]) => void,
): Promise<void> {
  let runs = 0;
  await fc.assert(
    fc.property(plan, policy, choices, cuts, (steps, limits, picks, words) => {
      for (const [turn, { after, events }] of walk(steps, limits, picks, true).entries()) {
        if (after.status !== "running" || events.at(-1)?.type !== "RunStarted") continue;
        check(after, words, limits, picks.slice(turn + 1));
        runs += 1;
      }
    }),
    SAME_WALKS_EVERY_TIME,
  );
  expect(runs).toBeGreaterThan(0);
}

describe("a run that gives its place, whatever happened to the stream before and however often it does", () => {
  it("leaves the step, the attempt, the rungs and the tries as they were, and spends only what its sessions cost", async () => {
    await eachRunOfTheWalks((running, words, limits) => {
      const after = startAndGivePlace(running, words, limits);
      if (after.status !== "ready") throw new Error(`The stream is ${after.status}.`);
      expect(readWhatCutMayNotTouch(after)).toStrictEqual(readWhatCutMayNotTouch(running));
      const costs = words.reduce((total, { cost }) => total + cost, 0);
      expect(after.spentMicroUsd).toBe(running.spentMicroUsd + costs);
      expect(after.interrupted).toBe(running.interrupted || words.some(({ began }) => began));
    });
  });

  it("is made again at the next start, by the route it had, and ends then as if it had not been cut", async () => {
    await eachRunOfTheWalks((running, words, limits) => {
      const again = told(limits, startAndGivePlace(running, words, limits), start);
      const { step, attempt, route, standsInFor } = running;
      const hadBegun = words[0]?.began === true;
      expect(again.events).toMatchObject([
        { type: "RunStarted", step, attempt, ...(hadBegun ? { route } : {}) },
      ]);
      const [started] = again.events;
      if (hadBegun) expect(Object(started).standsInFor).toEqual(standsInFor);
      const [{ word }] = LAST_WORDS;
      const cut = told(limits, again.after, word).events.map(({ type }) => type);
      expect(cut).toEqual(told(limits, running, word).events.map(({ type }) => type));
    });
  });
});

describe("a stream that is told to give its place at any run of a walk, and walks on", () => {
  it("never has a log that makes no sense, and holds its place until the last word of its run", async () => {
    const endings = new Set<string>();
    await eachRunOfTheWalks((running, _words, limits, picks) => {
      const toldTo = told(limits, running, givePlace).after;
      for (const { before, events, after } of walkFrom(toldTo, running.plan, limits, picks, true)) {
        expect(after.status).not.toBe("inconsistent");
        if (before.status !== "running" || !before.isToldToGivePlace) continue;
        if (after.status !== "running") endings.add(String(events[0]?.type));
        else expect(askOf(after)).toBe(askOf(before));
        expect(apply(after, { type: "GivePlace" }, limits).events.length).toBe(0);
      }
    });
    expect([...endings]).toEqual(expect.arrayContaining(["PlaceGiven", "RunSucceeded", "StreamStopping"]));
  });
});
