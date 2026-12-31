import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decide } from "../decide/decide.ts";
import type { Plan } from "../plan/plan.ts";
import { NO_USAGE } from "../plan/run.ts";
import type { Policy } from "../policy/policy.ts";
import type { Instant } from "../shared/instant.ts";
import { hasSessionThatMayGivePlace, isToldToGivePlace } from "../state/decision.ts";
import { type Progress, progressWithoutStatusFields, readStepOfWork } from "../state/progress.ts";
import {
  type AtWork,
  isAtWork,
  isInFlight,
  isWaitingAfterGivingPlace,
  type StreamState,
  wantsPlace,
} from "../state/state.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { cancel, effectsOfTurn, resume, start, told } from "../testing/telling.ts";
import { askOf, instantAt, type Turn, walk, walkFrom } from "../testing/walk.ts";

const SAME_WALKS_EVERY_TIME = { numRuns: 400, seed: 1 };
const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const ONCE_EVERY_HOLD_ENDED = instantAt(1_000);
const givePlace = { type: "GivePlace", toldAt: ONCE_EVERY_HOLD_ENDED };
const usage = { ...NO_USAGE, turns: 1, costMicroUsd: 40_000 };
const report = { type: "ReportRun", ask: 0, usage };
const failure = { type: "ReportEffectFailure", ask: 0, why: "The session left no report." };
const failed = { ...report, outcome: { kind: "failed", why: "Stopped." }, session: "cut-short" };

const LAST_WORDS = [
  { word: failed, cost: 40_000, began: true, ofRun: false },
  {
    word: { ...report, outcome: { kind: "past_limit", why: "Late." } },
    cost: 40_000,
    began: true,
    ofRun: true,
  },
  { word: failure, cost: 0, began: true, ofRun: false },
  { word: { ...failure, agentNotBegun: true }, cost: 0, began: false, ofRun: false },
  {
    word: {
      ...report,
      usage: NO_USAGE,
      outcome: { kind: "setup_could_not_run", gate: "install", detail: "Ended." },
    },
    cost: 0,
    began: false,
    ofRun: true,
  },
  { word: { ...failed, usage: { ...usage, turns: 0 } }, cost: 40_000, began: false, ofRun: false },
] as const;
type Cut = (typeof LAST_WORDS)[number];
const cuts = fc.array(fc.constantFrom(...LAST_WORDS), { minLength: 1, maxLength: 3 });

const REPORT_OF_WORK = {
  planning: "ReportPlan",
  running: "ReportRun",
  diagnosing: "ReportDiagnosis",
  replanning: "ReportPlan",
  analyzing: "ReportAnalysis",
  reviewing: "ReportReview",
} as const;
const EVERY_WORK = Object.keys(REPORT_OF_WORK).sort();

type Session = {
  readonly asked: Turn;
  readonly atWork: AtWork;
  readonly words: readonly Cut[];
  readonly steps: Plan;
  readonly limits: Policy;
  readonly laterPicks: readonly number[];
};

function addressWordToWork({ status }: AtWork, { word }: Cut): object {
  return word.type === "ReportRun" ? { ...word, type: REPORT_OF_WORK[status] } : word;
}

function readWhatCutMayNotTouch(state: StreamState): object {
  if (state.status === "running" || state.status === "ready") return readWhatCutRunKeeps(state);
  const kept = { ask: undefined, spentMicroUsd: undefined, hold: undefined };
  return { ...state, ...kept, givingPlace: undefined, sessionLeft: undefined };
}

function readWhatCutRunKeeps(state: Progress): object {
  const {
    ask: _ask,
    spentMicroUsd: _spent,
    interrupted: _interrupted,
    otherHolds: _otherHolds,
    session: _session,
    ...kept
  } = progressWithoutStatusFields(state);
  return kept;
}

function startAndGivePlace({ atWork, words, limits }: Session): StreamState {
  let state: StreamState = atWork;
  for (const [index, cut] of words.entries()) {
    if (index > 0) state = told(limits, state, start).after;
    const order = told(limits, state, givePlace, givePlace);
    expect(order.after.status).toBe(atWork.status);
    expect(isInFlight(order.after)).toBe(true);
    expect(wantsPlace(order.after, instantAt(0))).toBe(true);
    expect(askOf(order.after)).toBe(askOf(state));
    const word = addressWordToWork(atWork, cut);
    const given = told(limits, order.after, word);
    expect(given.events.map(({ type }) => type)).toEqual(["PlaceGiven"]);
    expect(effectsOfTurn(given)).toEqual([]);
    state = given.after;
    expect(state.status).toBe(atWork.status === "running" ? "ready" : atWork.status);
    expect(isWaitingAfterGivingPlace(state)).toBe(true);
    expect(isInFlight(state)).toBe(false);
    expect(wantsPlace(state, ONCE_EVERY_HOLD_ENDED)).toBe(false);
    expect(told(limits, state, word).events).toEqual([]);
    expect(told(limits, state, givePlace).events).toEqual([]);
  }
  return state;
}

async function eachSessionOfTheWalks(check: (session: Session) => void): Promise<void> {
  const works = new Set<string>();
  await fc.assert(
    fc.property(plan, policy, choices, cuts, (steps, limits, picks, drawn) => {
      for (const [turn, asked] of walk(steps, limits, picks, true).entries()) {
        const { after } = asked;
        if (!isAtWork(after) || effectsOfTurn(asked).length === 0) continue;
        const ofWork = drawn.filter(({ ofRun }) => !ofRun || after.status === "running");
        const words = ofWork.length === 0 ? LAST_WORDS.slice(0, 1) : ofWork;
        check({ asked, atWork: after, words, steps, limits, laterPicks: picks.slice(turn + 1) });
        works.add(after.status);
      }
    }),
    SAME_WALKS_EVERY_TIME,
  );
  expect([...works].sort()).toEqual(EVERY_WORK);
}

const spentBy = (state: StreamState): number => Object(state).spentMicroUsd;

describe("a session that gives its place, whatever happened to the stream before and however often it does", () => {
  it("leaves the work, its rungs and its tries as they were, and spends only what its sessions cost", async () => {
    await eachSessionOfTheWalks((session) => {
      const { atWork, words } = session;
      const after = startAndGivePlace(session);
      expect(readWhatCutMayNotTouch(after)).toStrictEqual(readWhatCutMayNotTouch(atWork));
      const costs = words.reduce((total, { cost }) => total + cost, 0);
      expect(spentBy(after)).toBe(atWork.spentMicroUsd + costs);
      if (atWork.status !== "running" || after.status !== "ready") return;
      expect(after.interrupted).toBe(atWork.interrupted || words.some(({ began }) => began));
    });
  });

  it("is made again at the next start, by the route it had, and ends then as if it had not been cut", async () => {
    await eachSessionOfTheWalks((session) => {
      const { atWork, words, limits } = session;
      const again = told(limits, startAndGivePlace(session), start);
      const isRun = atWork.status === "running";
      const [started] = again.events;
      expect(again.events.map(({ type }) => type)).toEqual([isRun ? "RunStarted" : "PlaceTakenAgain"]);
      expect(started).toMatchObject(readStepOfWork(atWork));
      const route = atWork.status === "reviewing" ? atWork.reviewer : atWork.route;
      if (!isRun || words[0]?.began) {
        expect(Object(started).route).toEqual(route);
        expect(Object(started).standsInFor).toEqual(atWork.standsInFor);
      }
      expect(isInFlight(again.after)).toBe(true);
      const word = addressWordToWork(atWork, LAST_WORDS[0]);
      const cut = told(limits, again.after, word).events.map(({ type }) => type);
      expect(cut).toEqual(told(limits, atWork, word).events.map(({ type }) => type));
    });
  });

  it("asks at that start for the same work, under the next number and in the session that was left", async () => {
    await eachSessionOfTheWalks((session) => {
      const { asked, atWork, words, limits } = session;
      if (atWork.status === "running") return;
      const again = told(limits, startAndGivePlace(session), start);
      const [first] = effectsOfTurn(asked);
      const [effect, ...others] = effectsOfTurn(again);
      expect(others).toEqual([]);
      const { session: before, notBefore: _waited, ...work } = Object(first);
      const { session: goesOnIn, ...askedAgain } = Object(effect);
      const spent = "spentMicroUsd" in work ? { spentMicroUsd: spentBy(again.after) } : {};
      const ask = askOf(atWork) + words.length;
      expect(askedAgain).toStrictEqual({ ...work, ...spent, ask });
      const wasSessionLeft = words.some(({ word, began }) => began && "session" in word);
      expect(goesOnIn).toBe(wasSessionLeft ? "cut-short" : before);
      expect("session" in Object(effect)).toBe(goesOnIn !== undefined);
    });
  });
});

describe("a stream that gave its place, whatever happened to it before", () => {
  it("can always be started again, and can always be cancelled at once and taken up where it was", async () => {
    await eachSessionOfTheWalks((session) => {
      const { limits } = session;
      const gave = startAndGivePlace(session);
      expect(isInFlight(told(limits, gave, start).after)).toBe(true);
      const cancelled = told(limits, gave, cancel);
      expect(cancelled.events).toMatchObject([{ type: "StreamParked", reason: "cancelled" }]);
      expect(cancelled.after.status).toBe("parked");
      const takenUp = told(limits, cancelled.after, resume);
      expect(effectsOfTurn(takenUp)).toEqual([]);
      expect(askOf(takenUp.after)).toBe(askOf(gave));
      expect(isWaitingAfterGivingPlace(takenUp.after)).toBe(true);
      const goesOn = Object(effectsOfTurn(told(limits, takenUp.after, start))[0]);
      const wouldGoOn = Object(effectsOfTurn(told(limits, gave, start))[0]);
      expect(goesOn).toEqual(wouldGoOn);
    });
  });
});

const isGivingPlace = (state: StreamState): state is AtWork => isAtWork(state) && isToldToGivePlace(state);

function checkPlaceStillHeld(before: AtWork, after: StreamState, limits: Policy): void {
  expect(after.status).toBe(before.status);
  expect(askOf(after)).toBe(askOf(before));
  expect(isInFlight(after) && wantsPlace(after, instantAt(0))).toBe(true);
  expect(told(limits, after, givePlace).events).toEqual([]);
}

function checkOrderEnded(before: AtWork, { command, after }: Turn, limits: Policy): void {
  const lastWords = [REPORT_OF_WORK[before.status], "ReportEffectFailure", "CancelStream"];
  expect(lastWords).toContain(command.type);
  if (isAtWork(after)) expect(askOf(after)).toBeGreaterThan(askOf(before));
  else expect(told(limits, after, givePlace).events).toEqual([]);
}

describe("a stream that is told to give its place at any session of a walk, and walks on", () => {
  it("never has a log that makes no sense, and holds its place until the last word of its session", async () => {
    const endings = new Set<string>();
    const held = new Set<string>();
    await eachSessionOfTheWalks(({ atWork, steps, limits, laterPicks }) => {
      const toldTo = told(limits, atWork, givePlace).after;
      for (const turn of walkFrom(toldTo, steps, limits, laterPicks, true)) {
        const { before, events, after } = turn;
        expect(after.status).not.toBe("inconsistent");
        if (!isGivingPlace(before)) continue;
        if (isGivingPlace(after)) {
          checkPlaceStillHeld(before, after, limits);
          held.add(after.status);
        } else {
          checkOrderEnded(before, turn, limits);
          endings.add(String(events[0]?.type));
        }
      }
    });
    expect([...held].sort()).toEqual(EVERY_WORK);
    expect([...endings]).toEqual(
      expect.arrayContaining(["PlaceGiven", "RunSucceeded", "ReviewPassed", "StreamStopping"]),
    );
  });

  it("is told so exactly when the kernel answers that it has a session that may give its place", async () => {
    const taken = new Set<string>();
    const judgeOrder = (state: StreamState, now: Instant, limits: Policy, toldAt?: Instant) => {
      const order = { type: "GivePlace", ...(toldAt === undefined ? {} : { toldAt }) } as const;
      const decision = decide(state, order, limits);
      expect(decision.ok).toBe(hasSessionThatMayGivePlace(state, toldAt));
      if (!decision.ok) return;
      expect(isInFlight(state) && wantsPlace(state, now)).toBe(true);
      taken.add(state.status);
    };
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const [turn, { after }] of walk(steps, limits, picks, true).entries()) {
          judgeOrder(after, instantAt(turn), limits);
          judgeOrder(after, instantAt(turn), limits, instantAt(turn));
        }
      }),
      SAME_WALKS_EVERY_TIME,
    );
    expect([...taken].sort()).toEqual(EVERY_WORK);
  });
});
