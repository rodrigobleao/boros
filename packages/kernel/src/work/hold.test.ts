import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy/policy.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { apply, askOf, instantAt, type Turn, walk } from "../testing/walk.ts";
import { StreamCommandSchema } from "./commands.ts";
import { type StreamEvent, StreamEventSchema } from "./events.ts";
import { evolve } from "./evolve.ts";
import { PlanSchema } from "./plan.ts";
import { NO_USAGE, type Route } from "./run.ts";
import { ABSENT, isWaitingForSecondReading, type StreamState } from "./state.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

type PostponedEvent = Extract<StreamEvent, { readonly runtime: string }>;

const isPostponed = (event: StreamEvent): event is PostponedEvent => "runtime" in event;

/** The route that was asked for the work that a stream waits for: its agent, or its reviewer. */
function askedRoute(state: StreamState): Route | undefined {
  if (state.status === "reviewing") return state.reviewer;
  if (isWaitingForSecondReading(state)) return state.secondReading.route;
  return "route" in state ? state.route : undefined;
}

/**
 * What a turn that put work off must say: the runtime of the route that was asked, the model only
 * when the refusal named that route's own, and the same in the hold that the stream keeps.
 */
function expectHeldAsAsked(turn: Turn): void {
  const event = turn.events.find(isPostponed);
  if (event === undefined || !("outcome" in turn.command)) return;
  const { outcome } = turn.command;
  const asked = askedRoute(turn.before);
  const named = outcome.kind === "postponed" ? outcome.model : undefined;
  const model = named !== undefined && named === asked?.model ? named : undefined;
  expect(event.runtime).toBe(asked?.runtime);
  expect("model" in event).toBe(model !== undefined);
  expect(event.model).toBe(model);
  // What the log keeps is what the schema reads back: the hold is still there after a replay.
  expect(StreamEventSchema.parse(event)).toStrictEqual(event);
  const { runtime, until, why } = event;
  const hold = { runtime, ...(model === undefined ? {} : { model }), until, why };
  // An ask sent to the other route of its role waits for what is known of that one, and keeps this hold aside.
  const moved = "movesTo" in event && event.movesTo !== undefined;
  if (moved && "otherHolds" in turn.after) expect(turn.after.otherHolds).toContainEqual(hold);
  else if ("hold" in turn.after) expect(turn.after.hold).toStrictEqual(hold);
}

describe("a report of work that its runtime could not take", () => {
  it.each(["ReportPlan", "ReportRun", "ReportDiagnosis", "ReportReview", "ReportSecondReading"])(
    "is a command, %s, with the model that the runtime refused for and without one",
    (type) => {
      const whole = { kind: "postponed", until: instantAt(60), why: "out of quota" };
      const ofModel = { ...whole, model: "opus" };
      for (const outcome of [whole, ofModel]) {
        const report = { type, ask: 1, outcome, usage: NO_USAGE };
        expect(StreamCommandSchema.parse(report)).toStrictEqual(report);
      }
    },
  );
});

/** What the log says of holds and of the routes used meanwhile, each kind of event written by hand. */
describe("an event of work that a hold moved or put off", () => {
  const opus = { runtime: "claude", model: "opus" };
  const sonnet = { runtime: "claude", model: "sonnet" };
  const run = { step: 0, attempt: 1 };
  const refused = { ...opus, until: instantAt(60), why: "out of quota", usage: NO_USAGE };

  it.each([
    { type: "PlanningStarted", route: sonnet, standsInFor: opus },
    { type: "RunStarted", ...run, route: sonnet, standsInFor: opus },
  ])("is read back with the held route that it stands in for: $type", (event) => {
    expect(StreamEventSchema.parse(event)).toStrictEqual(event);
  });

  it.each([
    { type: "PlanningPostponed", ...refused },
    { type: "RunPostponed", ...run, ...refused },
    { type: "DiagnosisPostponed", step: 0, ...refused },
    { type: "ReplanningPostponed", ...refused },
    { type: "ReviewPostponed", round: 1, ...refused },
    { type: "SecondReadingPostponed", ...refused },
  ])("is read back with the model that is held: $type", (event) => {
    expect(StreamEventSchema.parse(event)).toStrictEqual(event);
  });

  it.each([
    { type: "DiagnosisPostponed", step: 0, ...refused },
    { type: "ReplanningPostponed", ...refused },
    { type: "ReviewPostponed", round: 1, ...refused },
  ])("is read back with the route that is asked next, the other one or its own: $type", (event) => {
    const toOther = { ...event, movesTo: { route: sonnet, standsInFor: opus } };
    expect(StreamEventSchema.parse(toOther)).toStrictEqual(toOther);
    const back = { ...event, movesTo: { route: opus } };
    expect(StreamEventSchema.parse(back)).toStrictEqual(back);
  });

  it("follows a go of the scheduler that is read back with the holds it saw", () => {
    const { usage: _, ...seen } = refused;
    const go = { type: "StartWork", held: [seen] };
    expect(StreamCommandSchema.parse(go)).toStrictEqual(go);
  });
});

describe("the hold that work put off leaves", () => {
  it("is of the model the refusal names only when that is the model of the route that was asked", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) expectHeldAsAsked(turn);
      }),
    );
  });

  it("names the model of the run that was refused, and holds the whole runtime for another one", () => {
    const opus = PolicySchema.parse({ routes: { implement: { runtime: "claude", model: "opus" } } });
    const onePlan = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);
    const planned = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: onePlan }, opus).after;
    const running = apply(planned, { type: "StartWork" }, opus).after;
    const refusedFor = (model: string) => {
      const outcome = {
        kind: "postponed",
        until: instantAt(40),
        why: "You've hit your limit",
        model,
      } as const;
      return apply(running, { type: "ReportRun", ask: askOf(running), outcome, usage: NO_USAGE }, opus);
    };
    const whole = { runtime: "claude", until: instantAt(40), why: "You've hit your limit" };

    expect(refusedFor("opus").events).toMatchObject([{ type: "RunPostponed", ...whole, model: "opus" }]);
    expect(refusedFor("opus").after).toMatchObject({ status: "ready", hold: { ...whole, model: "opus" } });
    expect(refusedFor("sonnet").events[0]).not.toHaveProperty("model");
    expect(refusedFor("sonnet").after).toMatchObject({ status: "ready", hold: whole });
  });

  it("is of the whole runtime after an event stored before a refusal could name a model", () => {
    const onePlan = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);
    const opus = PolicySchema.parse({ routes: { implement: { runtime: "claude", model: "opus" } } });
    const planned = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: onePlan }, opus).after;
    const running = apply(planned, { type: "StartWork" }, opus).after;
    const stored = { type: "RunPostponed", step: 0, attempt: 1, usage: NO_USAGE, runtime: "claude" };
    const event = StreamEventSchema.parse({ ...stored, until: 40_000, why: "out of quota" });

    expect(event).not.toHaveProperty("model");
    expect(evolve(running, event)).toMatchObject({
      status: "ready",
      hold: { runtime: "claude", until: 40_000, why: "out of quota" },
    });
    expect(evolve(running, event)).not.toHaveProperty("hold.model");
  });
});
