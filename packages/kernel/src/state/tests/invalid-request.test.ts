import { describe, expect, it } from "vitest";
import { evolve } from "../../evolve/evolve.ts";
import { MAX_SUMMARY_CHARS } from "../../plan/plan.ts";
import type { Policy } from "../../policy/policy.ts";
import { PAST_FORECAST, SESSIONS_AT_WORK } from "../../testing/invalid-requests.ts";
import { atSecondStep, LADDER_LIMITS } from "../../testing/ladder-end.ts";
import {
  calledInvalid,
  cancel,
  effectsOfTurn,
  gaveUp,
  planned,
  resume,
  start,
  told,
} from "../../testing/telling.ts";
import { commitNumber, type Turn, usageAt } from "../../testing/walk.ts";
import { StreamCommandSchema } from "../commands.ts";
import { StreamEventSchema } from "../events.ts";
import type { StreamState } from "../state.ts";

const SAID = "messages: text content blocks must be non-empty";
const AGAIN = "messages.4: the signature of a thinking block is not valid";
const PARKED = { status: "parked", reason: "vendor_refused_request" };

const _invalidPlan = calledInvalid("ReportPlan");
const invalidRun = calledInvalid("ReportRun");
const _invalidDiagnosis = calledInvalid("ReportDiagnosis");
const _invalidAnalysis = calledInvalid("ReportAnalysis");
const _invalidReview = calledInvalid("ReportReview");

function typesOf(turn: Turn): string[] {
  return turn.events.map(({ type }) => type);
}

function askOnceStarted(limits: Policy, state: StreamState): object[] {
  const waitsForStart = state.status === "queued" || state.status === "ready";
  return waitsForStart ? effectsOfTurn(told(limits, state, start)) : [];
}

function whatItHadLeft(state: StreamState): object {
  const changedByAnyAsk = { ask: undefined, spentMicroUsd: undefined, wasRequestCalledInvalid: undefined };
  return { ...state, ...changedByAnyAsk };
}

describe.each(SESSIONS_AT_WORK)(
  "$session whose request the vendor called invalid",
  ({ limits, work, atWork, report }) => {
    const invalid = calledInvalid(report);
    const place = "step" in atWork ? { step: atWork.step, attempt: atWork.attempt } : {};
    const first = told(limits, atWork, invalid);
    const askedAgain = [...effectsOfTurn(first), ...askOnceStarted(limits, first.after)];
    const second = told(
      limits,
      first.after,
      ...(first.after.status === atWork.status ? [] : [start]),
      calledInvalid(report, AGAIN),
    );

    it("is put off, and says of what work, where it was, what it consumed and what the vendor said", () => {
      expect(first.events).toStrictEqual([
        { type: "RequestCalledInvalid", work, ...place, usage: usageAt(1), why: SAID },
      ]);
    });

    it("is asked again on the same route, under a new number and with no instant to wait for", () => {
      const ask = "ask" in atWork ? atWork.ask : 0;
      const route = atWork.status === "reviewing" ? atWork.reviewer : Object(atWork).route;
      expect(askedAgain).toHaveLength(1);
      expect(askedAgain).toMatchObject([{ ask: ask + 1, route }]);
      expect(askedAgain[0]).not.toHaveProperty("notBefore");
    });

    it("spends nothing of what the policy gives the stream, but the money that it cost", () => {
      const {
        route: _route,
        status,
        waitBeforeStart: _wait,
        standsInFor: _standsInFor,
        isToldToGivePlace: _isToldToGivePlace,
        givingPlace: _givingPlace,
        ...before
      } = Object(whatItHadLeft(atWork));
      const run = work === "run" ? { interrupted: true, session: undefined } : {};
      expect(whatItHadLeft(first.after)).toMatchObject({ ...before, ...run, hold: undefined });
      expect(first.after.status).toBe({ planning: "queued", running: "ready" }[String(status)] ?? status);
      expect(first.after).toMatchObject({
        spentMicroUsd: ("spentMicroUsd" in atWork ? atWork.spentMicroUsd : 0) + usageAt(1).costMicroUsd,
      });
    });

    it("stops the stream when it happens again, with what the vendor said last", () => {
      expect(second.events).toEqual([
        { type: "RequestCalledInvalid", work, ...place, usage: usageAt(1), why: AGAIN },
        { type: "StreamParked", reason: "vendor_refused_request", detail: AGAIN },
      ]);
      expect(second.after).toMatchObject({ ...PARKED, detail: AGAIN });
      expect(effectsOfTurn(second)).toEqual([{ kind: "Announce", ending: "parked" }]);
    });

    it("asks for the same once the stream is taken up again, with what it had left and one more to spare", () => {
      const takenUp = told(limits, second.after, resume);
      expect(whatItHadLeft(takenUp.after)).toEqual(whatItHadLeft(first.after));
      expect(takenUp.after).toMatchObject({ wasRequestCalledInvalid: false });
      const asked = [...effectsOfTurn(takenUp), ...askOnceStarted(limits, takenUp.after)];
      expect(asked.map((effect) => ({ ...effect, ask: 0 }))).toEqual(
        askedAgain.map((effect) => ({
          ...effect,
          ask: 0,
          ...("spentMicroUsd" in effect ? { spentMicroUsd: Object(takenUp.after).spentMicroUsd } : {}),
        })),
      );
      const waits = takenUp.after.status === "queued" || takenUp.after.status === "ready";
      const again = told(limits, takenUp.after, ...(waits ? [start] : []), invalid);
      expect(typesOf(again)).toEqual(["RequestCalledInvalid"]);
    });
  },
);

describe("a run whose request the vendor called invalid", () => {
  const running = told(LADDER_LIMITS, planned(), start, { ...gaveUp, session: "worker" }, start).after;
  const reported = { ...invalidRun, session: "broken", base: commitNumber(3) };

  it("says the session it left and the commit it started from", () => {
    expect(running).toMatchObject({ status: "running", session: "worker" });
    expect(told(LADDER_LIMITS, running, reported).events).toEqual([
      {
        type: "RequestCalledInvalid",
        work: "run",
        step: 0,
        attempt: 2,
        usage: usageAt(1),
        session: "broken",
        base: commitNumber(3),
        why: SAID,
      },
    ]);
  });

  it("is followed by one with no session, told that the last one was cut short and what failed before", () => {
    const [run] = effectsOfTurn(told(LADDER_LIMITS, running, reported, start));
    const feedback = { kind: "run_failed", why: "it does not build" };
    expect(run).toMatchObject({ kind: "ExecuteRun", step: 0, attempt: 2 });
    expect(Object(run).continues).toEqual({ interrupted: true, feedback });
  });

  it("is no run without a turn, and leaves the count of those as it was", () => {
    const silent = { ...gaveUp, usage: { ...gaveUp.usage, turns: 0 } };
    const invalidWithoutTurn = { ...invalidRun, usage: { ...usageAt(1), turns: 0 } };
    const turn = told(LADDER_LIMITS, planned(), start, silent, start, invalidWithoutTurn);
    expect(typesOf(turn)).toEqual(["RequestCalledInvalid"]);
    expect(turn.after).toMatchObject({ runsWithoutTurnInARow: 1 });
  });
});

describe("the log and the commands of a request called invalid", () => {
  it("cannot follow a session of another kind, or a stream with no session at work", () => {
    const event = StreamEventSchema.parse({
      type: "RequestCalledInvalid",
      work: "review",
      usage: usageAt(1),
      why: SAID,
    });
    const running = told(LADDER_LIMITS, planned(), start).after;
    for (const state of [running, planned()]) {
      expect(evolve(state, event)).toEqual({
        status: "inconsistent",
        event: "RequestCalledInvalid",
        previous: state.status,
      });
    }
  });

  it("hold what the vendor said up to the length of a summary, and no more", () => {
    const most = "x".repeat(MAX_SUMMARY_CHARS);
    const command = (why: string) =>
      StreamCommandSchema.safeParse({ ...invalidRun, ask: 1, outcome: { kind: "invalid_request", why } });
    const event = (why: string) =>
      StreamEventSchema.safeParse({ type: "RequestCalledInvalid", work: "run", usage: usageAt(1), why });
    for (const read of [command, event]) {
      expect(read(most).success).toBe(true);
      expect(read(`${most}x`).success).toBe(false);
    }
    const once = told(LADDER_LIMITS, atSecondStep(LADDER_LIMITS), start, invalidRun).after;
    expect(told(LADDER_LIMITS, once, start, calledInvalid("ReportRun", most)).after).toMatchObject({
      detail: most,
    });
  });

  it("park a stream that was told to stop as cancelled, whatever the vendor said of the request", () => {
    const stopping = told(PAST_FORECAST, planned(PAST_FORECAST), start, invalidRun, start, cancel).after;
    const turn = told(PAST_FORECAST, stopping, invalidRun);
    expect(typesOf(turn)).toEqual(["WorkStopped", "StreamParked"]);
    expect(turn.after).toMatchObject({ status: "parked", reason: "cancelled" });
  });
});
