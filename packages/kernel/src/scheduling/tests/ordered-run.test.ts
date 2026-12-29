import { describe, expect, it } from "vitest";
import type { Route } from "../../plan/run.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import type { Hold } from "../../state/state.ts";
import {
  ANALYST_ROUTE,
  policyWithForecastOfOneDollar,
  STREAMS_ENDED_BY_ANALYST,
} from "../../testing/past-forecast.ts";
import { gaveUp, planned, resume, start, told } from "../../testing/telling.ts";
import { instantAt } from "../../testing/walk.ts";
import { holdsInForce, selectStartable } from "../schedule.ts";

const WRITER = { runtime: "writer" };
const LIMITS = policyWithForecastOfOneDollar({ maxAttemptsPerStep: 4 }, { implement: WRITER });
const TAKEN_UP = StreamIdSchema.parse("taken-up");
const HELD = StreamIdSchema.parse("held");
const HOLD_ENDS_AT = 60;

function besideStreamThatKnowsHoldOf(state: ReturnType<typeof planned>, { runtime }: Route) {
  const waiting = planned(LIMITS);
  if (waiting.status !== "ready") throw new Error(waiting.status);
  const hold: Hold = { runtime, until: instantAt(HOLD_ENDS_AT), why: "no quota" };
  return [
    { id: TAKEN_UP, state },
    { id: HELD, state: { ...waiting, hold } },
  ];
}

describe.each(STREAMS_ENDED_BY_ANALYST)(
  "the scheduler, for a stream that its analyst ended with $left and that its owner had go on",
  ({ ended, place }) => {
    const ordered = told(LIMITS, ended(LIMITS), resume).after;
    const startOf = (state: typeof ordered, held: Route, atSecond: number) => {
      const streams = besideStreamThatKnowsHoldOf(state, held);
      const now = instantAt(atSecond);
      if (!selectStartable(streams, LIMITS, now).includes(TAKEN_UP)) return "waits";
      return told(LIMITS, state, { type: "StartWork", held: holdsInForce(streams, now) }).events;
    };
    const orderedRun = [{ type: "RunStarted", ...place, route: WRITER }];

    it("starts the ordered run while the route of the analyst is held", () => {
      expect(startOf(ordered, ANALYST_ROUTE, HOLD_ENDS_AT - 1)).toEqual(orderedRun);
    });

    it("keeps the ordered run waiting while the route of the run is held, and starts it once that ends", () => {
      expect(startOf(ordered, WRITER, HOLD_ENDS_AT - 1)).toBe("waits");
      expect(startOf(ordered, WRITER, HOLD_ENDS_AT)).toEqual(orderedRun);
    });

    it("goes by the route of the analyst again once that run used the order up", () => {
      const after = told(LIMITS, ordered, start, gaveUp).after;
      expect(startOf(after, ANALYST_ROUTE, HOLD_ENDS_AT - 1)).toBe("waits");
      expect(startOf(after, WRITER, HOLD_ENDS_AT - 1)).toMatchObject([{ type: "AnalystAsked" }]);
    });
  },
);
