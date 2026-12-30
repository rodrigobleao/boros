import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NO_USAGE, type Route } from "../../plan/run.ts";
import { PolicySchema } from "../../policy/policy.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import type { Hold, StreamState } from "../../state/state.ts";
import { plan, policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import { ONE_STEP, planned, told } from "../../testing/telling.ts";
import { apply, instantAt, walk } from "../../testing/walk.ts";
import { heldUntil, holdsInForce, holdsOf, selectStartable } from "../schedule.ts";

const ID = StreamIdSchema.parse("gave-its-place");
const OTHER = StreamIdSchema.parse("another");
const own: Route = { runtime: "claude", model: "opus" };
const standIn: Route = { runtime: "codex" };
const limits = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, implement: { ...own, whileHeld: standIn } },
});

const HELD_UNTIL = instantAt(10);
const WHILE_HELD = instantAt(5);
const ONCE_OVER = instantAt(20);
const holdOf = ({ runtime }: Route, until = HELD_UNTIL): Hold => ({ runtime, until, why: "Out of quota." });

const cutShort = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "failed", why: "Stopped." },
  usage: { ...NO_USAGE, turns: 1 },
  session: "cut-short",
};
const gaveItsPlaceOn = (...held: Hold[]) =>
  told(limits, planned(limits, ONE_STEP), { type: "StartWork", held }, { type: "GivePlace" }, cutShort).after;

function startSeenBySchedulerAndRules(state: StreamState, now = WHILE_HELD, heldElsewhere: Hold[] = []) {
  const elsewhere = { ...Object(planned(limits)), otherHolds: heldElsewhere };
  const streams = [
    { id: ID, state },
    { id: OTHER, state: elsewhere },
  ];
  const isChosen = selectStartable(streams, limits, now).includes(ID);
  const held = holdsInForce(streams, now);
  const [started] = apply(state, { type: "StartWork", held }, limits).events;
  return { isChosen, started };
}

describe("the start of a stream that gave its place", () => {
  it("is on the route its run stood in on, also once its own route takes work again", () => {
    const state = gaveItsPlaceOn(holdOf(own));
    for (const now of [WHILE_HELD, ONCE_OVER]) {
      const { isChosen, started } = startSeenBySchedulerAndRules(state, now);
      expect(isChosen).toBe(true);
      expect(started).toStrictEqual({
        type: "RunStarted",
        step: 0,
        attempt: 1,
        route: standIn,
        standsInFor: own,
      });
    }
  });

  it("is on the other route of its role while the one it had is held", () => {
    const from = (state: StreamState, held: Hold) => startSeenBySchedulerAndRules(state, WHILE_HELD, [held]);
    const backToItsOwn = from(gaveItsPlaceOn(holdOf(own, instantAt(1))), holdOf(standIn));
    expect(backToItsOwn.isChosen).toBe(true);
    expect(backToItsOwn.started).toStrictEqual({ type: "RunStarted", step: 0, attempt: 1, route: own });
    const toTheOther = from(gaveItsPlaceOn(), holdOf(own));
    expect(toTheOther.isChosen).toBe(true);
    expect(toTheOther.started).toMatchObject({ route: standIn, standsInFor: own });
  });

  it("waits while both are held", () => {
    const state = gaveItsPlaceOn(holdOf(own));
    expect(startSeenBySchedulerAndRules(state, WHILE_HELD, [holdOf(own), holdOf(standIn)]).isChosen).toBe(
      false,
    );
  });

  it("is a run and never its analyst, on a route that takes work, whenever the scheduler starts it", async () => {
    let pastForecast = 0;
    const choices = fc.array(fc.nat(), { maxLength: 60, size: "max" });
    await fc.assert(
      fc.property(plan, policy, choices, fc.nat({ max: 60 }), (steps, drawn, picks, turn) => {
        for (const { after } of walk(steps, drawn, picks, true)) {
          if (after.status !== "running") continue;
          const costly = { ...cutShort, usage: { ...cutShort.usage, costMicroUsd: 90_000_000 } };
          const state = told(drawn, after, { type: "GivePlace" }, costly).after;
          const streams = [{ id: ID, state }];
          const now = instantAt(turn);
          if (!selectStartable(streams, drawn, now).includes(ID)) continue;
          const [started] = apply(
            state,
            { type: "StartWork", held: holdsInForce(streams, now) },
            drawn,
          ).events;
          if (started?.type !== "RunStarted") throw new Error(`The start gave ${started?.type}.`);
          expect(heldUntil(holdsOf(streams), started.route, now)).toBeUndefined();
          pastForecast += 1;
        }
      }),
    );
    expect(pastForecast).toBeGreaterThan(0);
  });
});
