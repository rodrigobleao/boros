import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evolve } from "../evolve/evolve.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { type Held, policyOfStream, type StartConditions } from "../policy/request.ts";
import type { StreamEvent } from "../state/events.ts";
import { StreamEventSchema } from "../state/events.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { commitId, plan, policy, policyHash, startConditions, TEST_POLICY } from "../testing/arbitraries.ts";
import {
  changed,
  effectsOfTurn,
  gaveUp,
  NAMED_CHANGES,
  noDiagnosis,
  ONE_STEP,
  passed,
  planned,
  ran,
  refusedByGate,
  SEALED,
  sealed,
  start,
  told,
} from "../testing/telling.ts";
import { apply, type Turn, walk } from "../testing/walk.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const opening = fc.record({
  own: fc.boolean(),
  autonomy: fc.constantFrom(undefined, "T0", "T1", "T2", "T3"),
});

const WORKER = { runtime: "scripted" };
const DIAGNOSER = { runtime: "claude", model: "large" };

const EVERY_START = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 1,
  gates: { rerunsOnFailure: 0 },
  routes: { implement: WORKER, diagnose: DIAGNOSER },
  review: { fromTier: "T1" },
});

const STARTS_IN_ORDER = [
  "PlanningStarted",
  "RunStarted",
  "DiagnosisStarted",
  "DiagnosisStarted",
  "ChangeAssessed",
];

function heldUnder(limits: Policy, conditions?: StartConditions): Held {
  return policyOfStream(limits, { own: false, autonomy: undefined }, conditions);
}

function everyStartUnder(limits: Held): StreamEvent[] {
  const opened = apply(ABSENT, { type: "OpenStream", intent: "a request" }, limits).after;
  const ready = planned(limits, ONE_STEP);
  return [
    told(limits, opened, start),
    told(limits, ready, start),
    told(limits, ready, start, gaveUp),
    told(limits, ready, start, ran, refusedByGate),
    told(limits, ready, start, ran, passed, sealed, changed(NAMED_CHANGES.manifest)),
  ].flatMap(({ events }) => events.slice(-1));
}

const ALWAYS_START_WORK = [
  "PlanningStarted",
  "RunStarted",
  "DiagnosisStarted",
  "JoinedReviewAsked",
  "PlaceTakenAgain",
];

function startsWork(event: StreamEvent): boolean {
  if (event.type === "ChangeAssessed") return event.reviewer !== undefined;
  return ALWAYS_START_WORK.includes(event.type);
}

function conditionsExpectedOf(event: StreamEvent, given: StartConditions): StartConditions {
  if (startsWork(event)) return given;
  const { borosCommit } = given;
  const saysCommit =
    event.type === "StreamParked" && ["attempts_exhausted", "review_not_converging"].includes(event.reason);
  return saysCommit && borosCommit !== undefined ? { borosCommit } : {};
}

function conditionsSaidBy(event: object): object {
  return Object.fromEntries(
    Object.entries(event).filter(([field]) => field === "policyHash" || field === "borosCommit"),
  );
}

function withoutConditions(holder: StreamEvent | StreamState): object {
  return Object.fromEntries(
    Object.entries(holder).filter(([field]) => field !== "policyHash" && field !== "borosCommit"),
  );
}

function eventsOf(turns: readonly Turn[]): StreamEvent[] {
  return turns.flatMap(({ events }) => events);
}

describe("the policy hash and the commit of boros that a start of work says", () => {
  it("are exactly the ones it was given, each only when it is known, on every kind of start", async () => {
    await fc.assert(
      fc.property(startConditions, (conditions) => {
        const starts = everyStartUnder(heldUnder(EVERY_START, conditions));
        expect(starts.map(({ type }) => type)).toEqual(STARTS_IN_ORDER);
        for (const event of starts) {
          expect(conditionsSaidBy(event)).toStrictEqual(conditions);
          expect(StreamEventSchema.parse(event)).toStrictEqual(event);
        }
      }),
    );
  });

  it("are said by every start of a stream, the commit also by a park for spent tries, and by no other event, whatever is asked and in whatever order", async () => {
    await fc.assert(
      fc.property(
        plan,
        policy,
        opening,
        startConditions,
        choices,
        (steps, owner, opened, conditions, picks) => {
          const turns = walk(steps, policyOfStream(owner, opened, conditions), picks, true);
          for (const event of eventsOf(turns)) {
            expect(conditionsSaidBy(event), event.type).toStrictEqual(
              conditionsExpectedOf(event, conditions),
            );
          }
        },
      ),
    );
  });

  it("differ between two starts that were given two different hashes", async () => {
    const twoHashes = fc.tuple(policyHash, policyHash).filter(([one, other]) => one !== other);
    await fc.assert(
      fc.property(twoHashes, commitId, ([one, other], borosCommit) => {
        const first = everyStartUnder(heldUnder(EVERY_START, { policyHash: one, borosCommit }));
        const second = everyStartUnder(heldUnder(EVERY_START, { policyHash: other, borosCommit }));
        expect(first.map(conditionsSaidBy)).toStrictEqual(
          first.map(() => ({ policyHash: one, borosCommit })),
        );
        expect(second.map(conditionsSaidBy)).toStrictEqual(
          second.map(() => ({ policyHash: other, borosCommit })),
        );
      }),
    );
  });

  it("are left out of the assessment of a change that nobody reviews", async () => {
    await fc.assert(
      fc.property(startConditions, (conditions) => {
        const limits = heldUnder(EVERY_START, conditions);
        const toAssess = [start, ran, passed, sealed, changed(NAMED_CHANGES.text)];
        const { events } = told(limits, planned(limits, ONE_STEP), ...toAssess);
        expect(events).toStrictEqual([
          {
            type: "ChangeAssessed",
            head: SEALED,
            tier: "T0",
            because: expect.any(String),
            files: 1,
            lines: 4,
          },
        ]);
      }),
    );
  });

  it("are left out of the start of a new plan of what is left", async () => {
    await fc.assert(
      fc.property(startConditions, (conditions) => {
        const limits = heldUnder(EVERY_START, conditions);
        const { events } = told(limits, planned(limits, ONE_STEP), start, gaveUp, noDiagnosis);
        expect(events.slice(-1)).toStrictEqual([
          {
            type: "ReplanningStarted",
            step: 0,
            feedback: { kind: "run_failed", why: "it does not build" },
            route: WORKER,
          },
        ]);
      }),
    );
  });
});

describe("a stream whose starts say no policy hash and no commit of boros", () => {
  it("writes each start as it was written before a start could say them", () => {
    expect(everyStartUnder(heldUnder(EVERY_START))).toStrictEqual([
      { type: "PlanningStarted", route: WORKER },
      { type: "RunStarted", step: 0, attempt: 1, route: WORKER },
      {
        type: "DiagnosisStarted",
        step: 0,
        feedback: { kind: "run_failed", why: "it does not build" },
        route: DIAGNOSER,
      },
      {
        type: "DiagnosisStarted",
        step: 0,
        feedback: { kind: "gate_failed", gate: "tests", detail: "1 failed" },
        route: DIAGNOSER,
      },
      {
        type: "ChangeAssessed",
        head: SEALED,
        tier: "T2",
        because: expect.any(String),
        files: 2,
        lines: 12,
        reviewer: WORKER,
        judges: { checks: ["package.json"], tests: [] },
      },
    ]);
  });

  it("is decided, folded and carried out as one whose starts say them, but for the two fields", async () => {
    await fc.assert(
      fc.property(
        plan,
        policy,
        opening,
        startConditions,
        choices,
        (steps, owner, opened, conditions, picks) => {
          const saying = walk(steps, policyOfStream(owner, opened, conditions), picks, true);
          const silent = walk(steps, policyOfStream(owner, opened), picks, true);
          expect(eventsOf(silent).map(conditionsSaidBy)).toStrictEqual(eventsOf(silent).map(() => ({})));
          expect(eventsOf(saying).map(withoutConditions)).toStrictEqual(eventsOf(silent));
          expect(saying.map(({ after }) => withoutConditions(after))).toStrictEqual(
            silent.map(({ after }) => withoutConditions(after)),
          );
          expect(saying.map(effectsOfTurn)).toStrictEqual(silent.map(effectsOfTurn));
        },
      ),
    );
  });

  it("replays to the same state as one whose starts say them, but for the commit of a park", async () => {
    await fc.assert(
      fc.property(plan, policy, startConditions, choices, (steps, owner, conditions, picks) => {
        const events = eventsOf(walk(steps, heldUnder(owner, conditions), picks, true));
        const silent = events.map((event) => StreamEventSchema.parse(withoutConditions(event)));
        expect(silent.reduce(evolve, ABSENT)).toStrictEqual(withoutConditions(events.reduce(evolve, ABSENT)));
      }),
    );
  });
});
