import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evolve } from "../evolve/evolve.ts";
import type { Forecast, MergedStream } from "../policy/forecast.ts";
import { PolicySchema } from "../policy/policy.ts";
import { canCommandRecordPlan, type StreamCommand } from "../state/commands.ts";
import { type StreamEvent, StreamEventSchema } from "../state/events.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { choices, plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import { gaveUp, ONE_STEP, plannedAs, start, TWO_STEPS, told } from "../testing/telling.ts";
import { apply, usageAt, walk } from "../testing/walk.ts";

const MERGED: readonly MergedStream[] = [{ steps: 1, costMicroUsd: 4_000_000 }];
const LIMITS = {
  ...PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 }),
  mergedStreams: MERGED,
};
const OF_TWO_STEPS: Forecast = { costMicroUsd: 8_000_000, basis: "all_streams", streams: 1 };

const bringingItsSteps: StreamCommand = { type: "PlanStream", intent: "Sell books.", plan: TWO_STEPS };
const withIntentAlone: StreamCommand = { type: "OpenStream", intent: "Sell books." };

type PlanEvent = Extract<StreamEvent, { type: "StreamPlanned" | "StreamReplanned" }>;

function plansIn(events: readonly StreamEvent[]): PlanEvent[] {
  return events.filter((event) => event.type === "StreamPlanned" || event.type === "StreamReplanned");
}

function forecastsGivenIn(events: readonly StreamEvent[]): (Forecast | undefined)[] {
  return events.flatMap((event) =>
    event.type === "StreamPlanned" || event.type === "StreamReplanned" || event.type === "AnalystSaidGoOn"
      ? [event.forecast]
      : [],
  );
}

function spentBy(state: StreamState): number {
  const holder = state.status === "parked" ? state.at : state;
  if (!("spentMicroUsd" in holder)) throw new Error(`A stream that is ${state.status} says no spending.`);
  return holder.spentMicroUsd;
}

function forecastKeptBy(state: StreamState): Forecast | undefined | "no plan" {
  const holder = state.status === "parked" || state.status === "stopping" ? state.at : state;
  return "plan" in holder ? holder.forecast : "no plan";
}

describe("the forecast that a plan carries", () => {
  it("is there for a plan that came with the request, and the stream keeps it", () => {
    const turn = apply(ABSENT, bringingItsSteps, LIMITS);
    expect(plansIn(turn.events)).toMatchObject([{ type: "StreamPlanned", forecast: OF_TWO_STEPS }]);
    expect(turn.after).toMatchObject({ status: "ready", forecast: OF_TWO_STEPS });
  });

  it("is there for a plan that boros made, of the whole stream with its planning, and the stream keeps it", () => {
    const opened = apply(ABSENT, withIntentAlone, LIMITS).after;
    const turn = told(LIMITS, opened, start, plannedAs(TWO_STEPS));
    expect(plansIn(turn.events)).toMatchObject([{ type: "StreamPlanned", forecast: OF_TWO_STEPS }]);
    expect(turn.after).toMatchObject({ status: "ready", forecast: OF_TWO_STEPS });
  });

  it("is, for a new plan, what was spent with the planning again and the forecast of the new steps", () => {
    const ready = apply(ABSENT, bringingItsSteps, LIMITS).after;
    const costlyRun = { ...gaveUp, usage: { ...gaveUp.usage, costMicroUsd: 3_000_000 } };
    const turn = told(LIMITS, ready, start, costlyRun, plannedAs(ONE_STEP));
    const costMicroUsd = 3_000_000 + usageAt(1).costMicroUsd + 4_000_000;
    const forecast = { costMicroUsd, basis: "all_streams", streams: 1 };
    expect(plansIn(turn.events)).toMatchObject([{ type: "StreamReplanned", forecast }]);
    expect(turn.after).toMatchObject({ status: "ready", forecast });
  });

  it("is on every plan of a stream, and on a new plan it is above what was spent, whatever is asked", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { events, after } of walk(steps, limits, picks, true)) {
          for (const { type, forecast } of plansIn(events)) {
            const leastMicroUsd = type === "StreamReplanned" ? spentBy(after) : 0;
            expect(forecast?.costMicroUsd).toBeGreaterThan(leastMicroUsd);
          }
        }
      }),
    );
  });
});

describe("the forecast that a stream with a plan keeps", () => {
  it("is the one of its latest plan or, when its analyst was asked since, the one that the analyst gave last", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        let latest: Forecast | undefined;
        for (const { events, after } of walk(steps, limits, picks, true)) {
          latest = forecastsGivenIn(events).at(-1) ?? latest;
          const kept = forecastKeptBy(after);
          if (kept !== "no plan") expect(kept).toEqual(latest);
        }
      }),
    );
  });

  it("is none after a plan and after a new plan that were written before plans had one", () => {
    const planned = StreamEventSchema.parse({ type: "StreamPlanned", intent: "Sell books.", plan: ONE_STEP });
    const old = evolve(ABSENT, planned);
    expect(planned).not.toHaveProperty("forecast");
    expect(old).toMatchObject({ status: "ready", forecast: undefined });

    const replanning = told(LIMITS, apply(ABSENT, bringingItsSteps, LIMITS).after, start, gaveUp).after;
    expect(forecastKeptBy(replanning)).toEqual(OF_TWO_STEPS);
    const replanned = StreamEventSchema.parse({
      type: "StreamReplanned",
      step: 0,
      steps: ONE_STEP,
      assumptions: [],
      usage: usageAt(1),
    });
    expect(evolve(replanning, replanned)).toMatchObject({ status: "ready", forecast: undefined });
  });
});

describe("the commands that may record a plan", () => {
  it("are the ones that bring one, and no plan is recorded for any other", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { command, events } of walk(steps, limits, picks, true)) {
          if (plansIn(events).length > 0) expect(canCommandRecordPlan(command)).toBe(true);
        }
      }),
    );
  });

  it.each<[string, StreamCommand, boolean]>([
    ["a request with its steps", bringingItsSteps, true],
    ["a request with an intent alone", withIntentAlone, false],
    [
      "a planning that gave a plan",
      {
        type: "ReportPlan",
        ask: 1,
        outcome: { kind: "planned", plan: TWO_STEPS, assumptions: [] },
        usage: usageAt(1),
      },
      true,
    ],
    [
      "a planning that gave none",
      { type: "ReportPlan", ask: 1, outcome: { kind: "failed", why: "nothing" }, usage: usageAt(1) },
      false,
    ],
    ["the go of the scheduler", { type: "StartWork" }, false],
  ])("%s", (_what, command, expected) => {
    expect(canCommandRecordPlan(command)).toBe(expected);
  });
});
