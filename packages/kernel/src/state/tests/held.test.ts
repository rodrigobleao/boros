import { describe, expect, it } from "vitest";
import { PlanSchema } from "../../plan/plan.ts";
import { NO_USAGE } from "../../plan/run.ts";
import { PolicySchema } from "../../policy/policy.ts";
import { InstantSchema } from "../../shared/instant.ts";
import { apply, askOf } from "../../testing/walk.ts";
import { holdOn, movedAfter, rememberLatestHold, startAmong } from "../held.ts";
import { ABSENT, type Hold } from "../state.ts";

const opus = { runtime: "claude", model: "opus" };
const sonnet = { runtime: "claude", model: "sonnet" };

const held = (route: { runtime: string; model?: string }, until: number, why = "You've hit your limit") => ({
  ...route,
  until: InstantSchema.parse(until),
  why,
});

describe("the hold known that a route waits for", () => {
  it("is the one that ends last, in whatever order they were learnt", () => {
    const long = held(opus, 20);
    const short = held(opus, 10);
    expect(holdOn([long, short], opus)).toBe(long);
    expect(holdOn([short, long], opus)).toBe(long);
  });

  it("is the one known first, of two that end together", () => {
    const first = held(opus, 20, "said first");
    const second = held({ runtime: "claude" }, 20, "said second");
    expect(holdOn([first, second], opus)).toBe(first);
    expect(holdOn([second, first], opus)).toBe(second);
  });

  it("is of its whole runtime or of its exact model, and nothing when no hold is of either", () => {
    const whole = held({ runtime: "claude" }, 5);
    expect(holdOn([held(sonnet, 30), whole, held({ runtime: "codex" }, 40)], opus)).toBe(whole);
    expect(holdOn([held(sonnet, 30)], opus)).toBeUndefined();
  });
});

describe("the holds that a stream remembers", () => {
  it("gain a hold of another runtime, or of another model, beside the ones known", () => {
    const known = [held(opus, 20)];
    const ofCodex = held({ runtime: "codex", model: "opus" }, 5);
    const ofSonnet = held(sonnet, 5);
    expect(rememberLatestHold(known, ofCodex)).toStrictEqual([...known, ofCodex]);
    expect(rememberLatestHold(known, ofSonnet)).toStrictEqual([...known, ofSonnet]);
  });

  it("keep the later of two holds of the same runtime and model, and the one known first when they end together", () => {
    const known: Hold[] = [held(sonnet, 30), held(opus, 20, "said first")];
    expect(rememberLatestHold(known, held(opus, 10))).toBe(known);
    expect(rememberLatestHold(known, held(opus, 20, "said second"))).toBe(known);
    const later = held(opus, 21);
    expect(rememberLatestHold(known, later)).toStrictEqual([held(sonnet, 30), later]);
  });

  it("are the same when there is no hold to add", () => {
    const known = [held(opus, 20)];
    expect(rememberLatestHold(known, undefined)).toBe(known);
  });
});

describe("where an ask that was put off goes next", () => {
  it("goes back to its own route from one that stood in, even when the policy names that one no more", () => {
    const known = [held(opus, 10), held(sonnet, 20)];
    expect(movedAfter(sonnet, opus, undefined, known)).toStrictEqual({ route: opus });
    // The route that the policy names now is not the one that was asked: the ask is between its own and the one asked.
    const haiku = { runtime: "claude", model: "haiku" };
    expect(movedAfter(sonnet, opus, haiku, known)).toStrictEqual({ route: opus });
    expect(movedAfter(sonnet, opus, haiku, [held(opus, 30), held(sonnet, 20)])).toBeUndefined();
  });
});

describe("where an ask that was put off goes next, of two routes whose holds are known or not", () => {
  it("goes to the route whose hold ends first, from either of the two", () => {
    const otherFirst = [held(opus, 20), held(sonnet, 10)];
    expect(movedAfter(opus, undefined, sonnet, otherFirst)).toStrictEqual({
      route: sonnet,
      standsInFor: opus,
    });
    expect(movedAfter(sonnet, opus, undefined, otherFirst)).toBeUndefined();
    const ownFirst = [held(opus, 10), held(sonnet, 20)];
    expect(movedAfter(opus, undefined, sonnet, ownFirst)).toBeUndefined();
    expect(movedAfter(sonnet, opus, undefined, ownFirst)).toStrictEqual({ route: opus });
  });

  it("goes to its own route when the two holds end at the same instant", () => {
    const together = [held(opus, 20), held(sonnet, 20)];
    expect(movedAfter(opus, undefined, sonnet, together)).toBeUndefined();
    expect(movedAfter(sonnet, opus, undefined, together)).toStrictEqual({ route: opus });
  });

  it("goes to the other route when no hold of that one is known", () => {
    const ofOwn = [held(opus, 20)];
    expect(movedAfter(opus, undefined, sonnet, ofOwn)).toStrictEqual({ route: sonnet, standsInFor: opus });
    expect(movedAfter(sonnet, opus, undefined, ofOwn)).toBeUndefined();
  });

  it("goes to its own route when no hold of that one is known, whether one of the other is known or not", () => {
    expect(movedAfter(sonnet, opus, undefined, [held(sonnet, 20)])).toStrictEqual({ route: opus });
    expect(movedAfter(opus, undefined, sonnet, [held(sonnet, 20)])).toBeUndefined();
    expect(movedAfter(sonnet, opus, undefined, [])).toStrictEqual({ route: opus });
    expect(movedAfter(opus, undefined, sonnet, [])).toBeUndefined();
  });

  it("stays on the route of a role that names no other", () => {
    expect(movedAfter(opus, undefined, undefined, [held(opus, 20)])).toBeUndefined();
  });
});

describe("a planning that started on the route that stands in for the planner", () => {
  const limits = PolicySchema.parse({
    routes: { implement: { runtime: "scripted" }, plan: { ...opus, whileHeld: sonnet } },
  });
  const ofOpus = held(opus, 60_000);
  const queued = apply(ABSENT, { type: "OpenStream", intent: "a request" }, limits).after;
  const plan = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);

  it("keeps the hold of the planner aside, and the stream that it plans keeps it too", () => {
    const waiting = { ...queued, hold: ofOpus };
    const planning = apply(waiting, { type: "StartWork", held: [ofOpus] }, limits).after;
    expect(planning).toMatchObject({ status: "planning", route: sonnet, otherHolds: [ofOpus] });

    const outcome = { kind: "planned" as const, plan, assumptions: [] };
    const report = { type: "ReportPlan" as const, ask: askOf(planning), outcome, usage: NO_USAGE };
    expect(apply(planning, report, limits).after).toMatchObject({ status: "ready", otherHolds: [ofOpus] });
  });

  it("keeps nothing aside when it started on the planner, which took the work", () => {
    const waiting = { ...queued, hold: ofOpus };
    const planning = apply(waiting, { type: "StartWork", held: [] }, limits).after;
    expect(planning).toMatchObject({ status: "planning", route: opus, otherHolds: [] });
  });
});

describe("where work of a role starts among the holds in force", () => {
  it("waits when its own route and the one that stands in are both held, whatever other hold is in force", () => {
    const routing = { own: opus, whileHeld: sonnet };

    expect(startAmong(routing, [held(sonnet, 9), held(opus, 9)])).toBeUndefined();
    expect(startAmong(routing, [held(sonnet, 9)])).toEqual({ route: opus });
  });
});
