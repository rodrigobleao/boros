import { describe, expect, it } from "vitest";
import { decide } from "../decide/decide.ts";
import { evolve } from "../evolve/evolve.ts";
import { NO_USAGE } from "../plan/run.ts";
import { hasSessionThatMayGivePlace } from "../state/decision.ts";
import { isInFlight, isWaitingAfterGivingPlace, type StreamState, wantsPlace } from "../state/state.ts";
import { WITH_DIAGNOSIS } from "../testing/invalid-requests.ts";
import { LADDER_LIMITS } from "../testing/ladder-end.ts";
import {
  COST_MICRO_USD,
  givePlace,
  outOfQuota,
  READING,
  UNTIL,
  WORKED,
} from "../testing/sessions-that-read.ts";
import {
  approved,
  calledInvalid,
  cancel,
  effectsOfTurn,
  gaveUp,
  passed,
  planned,
  ran,
  refusedByGate,
  rejected,
  resume,
  saidReplan,
  sealed,
  start,
  told,
} from "../testing/telling.ts";
import { askOf, CHANGES, instantAt } from "../testing/walk.ts";

const noReport = { type: "ReportEffectFailure", ask: 0, why: "It ended without a report." };

function goOnAfter(state: StreamState, limits = LADDER_LIMITS): { kind: string; session?: string } {
  const waits = isWaitingAfterGivingPlace(state) || state.status === "queued";
  const [effect] = effectsOfTurn(told(limits, state, waits ? start : resume));
  return Object(effect);
}

describe.each(READING)("$session told to give its place", (each) => {
  const { kind, work, limits, atWork, lastWord, cutShort, giving, gave, where, route } = each;
  const spentBefore = Object(atWork).spentMicroUsd;

  it("starts with no order to give its place and no session before it", () => {
    expect(atWork).toMatchObject({ givingPlace: "no", sessionLeft: undefined });
  });

  it("says so in one event, and once, and holds its place until its last word", () => {
    const turn = told(limits, atWork, givePlace);
    expect(turn.events).toStrictEqual([{ type: "StreamGivingPlace", work, ...where }]);
    expect(effectsOfTurn(turn)).toEqual([]);
    expect(turn.after).toStrictEqual({ ...atWork, givingPlace: "told" });
    expect(isInFlight(giving) && wantsPlace(giving, instantAt(0))).toBe(true);
    expect(hasSessionThatMayGivePlace(giving)).toBe(true);
    expect(told(limits, giving, givePlace).events).toEqual([]);
    expect(isWaitingAfterGivingPlace(giving)).toBe(false);
  });

  it("gives it when it fails, with its cost and its session, in the status it had and waiting for a start", () => {
    const turn = told(limits, giving, cutShort);
    expect(turn.events).toStrictEqual([
      { type: "PlaceGiven", work, ...where, agentBegan: true, usage: WORKED, session: "cut-short" },
    ]);
    expect(effectsOfTurn(turn)).toEqual([]);
    expect(turn.after).toStrictEqual({
      ...atWork,
      spentMicroUsd: spentBefore + COST_MICRO_USD,
      givingPlace: "given",
      sessionLeft: "cut-short",
    });
    expect(isWaitingAfterGivingPlace(gave)).toBe(true);
    expect(isInFlight(gave) || wantsPlace(gave, instantAt(0))).toBe(false);
    expect(hasSessionThatMayGivePlace(gave)).toBe(false);
  });

  it("gives it when it leaves no report, and nobody knows what it consumed", () => {
    const turn = told(limits, giving, noReport);
    expect(turn.events).toStrictEqual([
      { type: "PlaceGiven", work, ...where, agentBegan: true, usage: { ...NO_USAGE, notKnown: true } },
    ]);
    expect(turn.after).toStrictEqual({ ...atWork, givingPlace: "given" });
  });

  it("keeps the session it had, and not the one of an agent that never began", () => {
    const goingOn = told(limits, gave, start, givePlace).after;
    const neverSpoke = { ...cutShort, usage: NO_USAGE, session: "never-spoke" };
    for (const word of [noReport, { ...noReport, agentNotBegun: true }, neverSpoke]) {
      const { events, after } = told(limits, goingOn, word);
      expect(events).toMatchObject([{ type: "PlaceGiven", agentBegan: word === noReport }]);
      expect(after).toMatchObject({ sessionLeft: "cut-short", givingPlace: "given" });
    }
  });

  it("is taken up by the next start, for the same work under the next ask, on its route and in its session", () => {
    const turn = told(limits, gave, start);
    expect(turn.events).toStrictEqual([{ type: "PlaceTakenAgain", work, ...where, route }]);
    expect(turn.after).toStrictEqual({ ...gave, givingPlace: "no", ask: askOf(atWork) + 1 });
    expect(effectsOfTurn(turn)).toMatchObject([
      { kind, route, ask: askOf(atWork) + 1, session: "cut-short" },
    ]);
    expect(effectsOfTurn(turn)).toHaveLength(1);
    expect(isWaitingAfterGivingPlace(turn.after)).toBe(false);
  });

  it("names no session at that start when none was left", () => {
    const [effect] = effectsOfTurn(told(limits, giving, noReport, start));
    expect(effect).toMatchObject({ kind });
    expect(effect).not.toHaveProperty("session");
  });

  it("says the policy and the boros of that start when they are known", () => {
    const startConditions = { borosCommit: "1".repeat(40) };
    const [taken] = told(Object({ ...limits, startConditions }), gave, start).events;
    expect(taken).toStrictEqual({ type: "PlaceTakenAgain", work, ...where, route, ...startConditions });
  });

  it("counts an answer that came by itself as it always does, and forgets the order", () => {
    const answers = [
      lastWord(outOfQuota),
      lastWord({ kind: "invalid_request", why: "No text." }),
      ...(work === "review" ? [approved, rejected] : []),
    ];
    for (const answer of answers) {
      const asAlways = told(limits, atWork, answer);
      const turn = told(limits, giving, answer);
      expect(asAlways.events.length).toBeGreaterThan(0);
      expect(turn.events).toStrictEqual(asAlways.events);
      expect(turn.after).toStrictEqual(asAlways.after);
      expect(effectsOfTurn(turn)).toEqual(effectsOfTurn(asAlways));
    }
  });

  it("hands its session on after a runtime put the same work off, and not after a failure or a request called invalid", () => {
    const goingOn = told(limits, gave, start).after;
    const askedNext = (word: object) => {
      const turn = told(limits, goingOn, word);
      const waits = turn.after.status === "queued";
      return effectsOfTurn(waits ? told(limits, turn.after, start) : turn)[0];
    };
    expect(askedNext(lastWord(outOfQuota))).toMatchObject({ kind, session: "cut-short" });
    expect(askedNext(calledInvalid(each.report))).toMatchObject({ kind });
    expect(askedNext(calledInvalid(each.report))).not.toHaveProperty("session");
    expect(askedNext(lastWord({ kind: "failed", why: "It gave no answer." }))).not.toHaveProperty("session");
  });

  it("leaves no session and no order in the state once an event says that it ended", () => {
    const goingOn = told(limits, gave, start, givePlace).after;
    const failed = lastWord({ kind: "failed", why: "It gave no answer." });
    for (const word of [failed, ...(work === "review" ? [rejected] : [])]) {
      const [ended] = told(limits, atWork, word).events;
      if (ended === undefined) throw new Error("Nothing says that the work ended.");
      const after = Object(evolve(goingOn, ended));
      expect(after.status).not.toBe("inconsistent");
      expect(after.sessionLeft).toBeUndefined();
      expect(after.givingPlace).not.toBe("told");
    }
  });

  it("takes no last word of other work for its own", () => {
    const ofOther = { ...cutShort, type: work === "review" ? "ReportRun" : "ReportReview" };
    const report = Object({ ...ofOther, ask: askOf(giving) });
    expect(decide(giving, report, limits).ok).toBe(false);
  });

  it("stops at once when it is cancelled after it gave its place, and goes on in its session once taken up", () => {
    const parked = told(limits, gave, cancel);
    expect(parked.events).toMatchObject([{ type: "StreamParked", reason: "cancelled" }]);
    const takenUp = told(limits, parked.after, resume);
    expect(effectsOfTurn(takenUp)).toEqual([]);
    expect(takenUp.after).toMatchObject({ status: atWork.status, givingPlace: "given", ask: askOf(gave) });
    expect(goOnAfter(takenUp.after, limits)).toMatchObject({ kind, session: "cut-short" });
  });

  it("stops at its last word when it is cancelled before it, forgets the order and keeps the session", () => {
    const parked = told(limits, giving, cancel, cutShort);
    expect(parked.events).toMatchObject([
      { type: "WorkStopped", usage: WORKED, session: "cut-short" },
      { type: "StreamParked", reason: "cancelled" },
    ]);
    expect(parked.after).toMatchObject({ at: { givingPlace: "no", sessionLeft: "cut-short" } });
    const takenUp = told(limits, parked.after, resume).after;
    expect(isWaitingAfterGivingPlace(takenUp)).toBe(false);
    const asked = takenUp.status === "queued" ? takenUp : parked.after;
    expect(goOnAfter(asked, limits)).toMatchObject({ kind, session: "cut-short" });
  });

  it("keeps the session it went on in when it is stopped and names no other", () => {
    const unnamed = lastWord({ kind: "failed", why: "It was stopped." });
    const parked = told(limits, gave, start, cancel, unnamed).after;
    expect(parked).toMatchObject({ at: { sessionLeft: "cut-short" } });
  });
});

describe("work that waits out a hold of its runtime, told to give its place", () => {
  const held = READING.filter(({ work }) => work !== "planning").map(
    ({ limits, atWork, lastWord, ...each }) => ({
      ...each,
      limits,
      state: told(limits, atWork, lastWord(outOfQuota)).after,
    }),
  );

  it.each(held)("refuses it for $session until the hold is over, and takes it from then on", (each) => {
    const { limits, state, cutShort } = each;
    const orderAt = (turn: number) => ({ ...givePlace, toldAt: instantAt(turn) });
    expect(state).toMatchObject({ hold: { until: UNTIL } });
    for (const [order, now] of [
      [givePlace, undefined],
      [orderAt(8), instantAt(8)],
    ] as const) {
      expect(told(limits, state, order).events).toEqual([]);
      expect(hasSessionThatMayGivePlace(state, now)).toBe(false);
    }
    expect(hasSessionThatMayGivePlace(state, UNTIL)).toBe(true);
    const giving = told(limits, state, orderAt(9));
    expect(giving.events).toMatchObject([{ type: "StreamGivingPlace" }]);
    expect(giving.after).toMatchObject({ hold: undefined, givingPlace: "told" });
    expect(told(limits, giving.after, cancel).events).toMatchObject([{ type: "StreamStopping" }]);
    const [effect] = effectsOfTurn(told(limits, giving.after, cutShort, start));
    expect(effect).toMatchObject({ session: "cut-short" });
    expect(effect).not.toHaveProperty("notBefore");
  });
});

describe("other work of a stream whose session gave its place", () => {
  const sessionOf = (session: string) => {
    const found = READING.find((each) => each.session === session);
    if (found === undefined) throw new Error(`There is no ${session}.`);
    return found;
  };

  it("is a later review with no session before it", () => {
    const { limits, gave } = sessionOf("a review");
    const again = [start, rejected, start, ran, passed, sealed];
    const change = { type: "ReportChange", ask: 0, change: CHANGES[2] };
    const turn = told(limits, gave, ...again, change);
    expect(effectsOfTurn(turn)).toMatchObject([{ kind: "ReviewChange", round: 2 }]);
    expect(effectsOfTurn(turn)[0]).not.toHaveProperty("session");
  });

  it("is a new plan with no session of the analyst that asked for it", () => {
    const { limits, gave } = sessionOf("an analyst past the forecast");
    const turn = told(limits, gave, start, saidReplan);
    expect(effectsOfTurn(turn)).toMatchObject([{ kind: "ReplanWork" }]);
    expect(effectsOfTurn(turn)[0]).not.toHaveProperty("session");
  });

  it("is a run in the session of the run before it, not in the one of the diagnosis", () => {
    const working = told(WITH_DIAGNOSIS, planned(WITH_DIAGNOSIS), start, { ...gaveUp, session: "worker" });
    const { after } = told(WITH_DIAGNOSIS, working.after, start, ran, refusedByGate, givePlace);
    expect(after.status).toBe("diagnosing");
    const cut = { ...sessionOf("a diagnosis").cutShort };
    expect(told(WITH_DIAGNOSIS, after, cut).after).toMatchObject({
      session: "worker",
      sessionLeft: "cut-short",
    });
  });
});
