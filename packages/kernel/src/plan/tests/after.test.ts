import { describe, expect, it } from "vitest";
import { StreamIdSchema } from "../../shared/ids.ts";
import { StreamCommandSchema } from "../../state/commands.ts";
import { StreamEventSchema } from "../../state/events.ts";
import { ABSENT } from "../../state/state.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { FORECAST_OF_TEST_POLICY } from "../../testing/telling.ts";
import { apply } from "../../testing/walk.ts";
import { AfterSchema, MAX_AFTER_STREAMS, PlanSchema } from "../plan.ts";
import { NO_USAGE } from "../run.ts";

const INTENT = "Sell books.";
const steps = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);
const after = [StreamIdSchema.parse("orders-page"), StreamIdSchema.parse("prices-in-cents")];

function nameStreams(count: number): string[] {
  return Array.from({ length: count }, (_, place) => `stream-${place}`);
}

const OPENINGS = [
  { type: "OpenStream", read: StreamCommandSchema },
  { type: "PlanStream", read: StreamCommandSchema },
  { type: "StreamOpened", read: StreamEventSchema },
  { type: "StreamPlanned", read: StreamEventSchema },
] as const;

describe("a request that names the streams it comes after", () => {
  it("opens a stream whose first event names the same streams, planned by boros or not", () => {
    const asked = apply(ABSENT, { type: "OpenStream", intent: INTENT, after }, TEST_POLICY);
    expect(asked.events).toStrictEqual([
      { type: "StreamOpened", intent: INTENT, after: ["orders-page", "prices-in-cents"] },
    ]);
    const brought = apply(ABSENT, { type: "PlanStream", intent: INTENT, plan: steps, after }, TEST_POLICY);
    expect(brought.events).toStrictEqual([
      {
        type: "StreamPlanned",
        intent: INTENT,
        plan: steps,
        after: ["orders-page", "prices-in-cents"],
        forecast: FORECAST_OF_TEST_POLICY,
      },
    ]);
  });

  it("names none when the request names none, and then the first event has no such field", () => {
    for (const unnamed of [{}, { after: undefined }]) {
      const asked = apply(ABSENT, { type: "OpenStream", intent: INTENT, ...unnamed }, TEST_POLICY);
      expect(asked.events).toStrictEqual([{ type: "StreamOpened", intent: INTENT }]);
      const brought = { type: "PlanStream", intent: INTENT, plan: steps, ...unnamed } as const;
      expect(apply(ABSENT, brought, TEST_POLICY).events).toStrictEqual([
        { type: "StreamPlanned", intent: INTENT, plan: steps, forecast: FORECAST_OF_TEST_POLICY },
      ]);
    }
  });

  it("says it on the opening alone: the plan that a planner writes for it names no stream", () => {
    const opened = apply(ABSENT, { type: "OpenStream", intent: INTENT, after }, TEST_POLICY);
    const planning = apply(opened.after, { type: "StartWork" }, TEST_POLICY);
    const outcome = { kind: "planned" as const, plan: steps, assumptions: [] };
    const planned = apply(
      planning.after,
      { type: "ReportPlan", ask: 1, outcome, usage: NO_USAGE },
      TEST_POLICY,
    );
    expect(planned.events).toStrictEqual([
      {
        type: "StreamPlanned",
        intent: INTENT,
        plan: steps,
        assumptions: [],
        usage: NO_USAGE,
        forecast: FORECAST_OF_TEST_POLICY,
      },
    ]);
  });
});

describe("the streams that a request comes after", () => {
  it("are one at least and eight at most, none named twice, each by the name of a stream", () => {
    expect(MAX_AFTER_STREAMS).toBe(8);
    const isTaken = (names: unknown) => AfterSchema.safeParse(names).success;
    expect(isTaken([])).toBe(false);
    expect(isTaken(nameStreams(1))).toBe(true);
    expect(isTaken(nameStreams(MAX_AFTER_STREAMS))).toBe(true);
    expect(isTaken(nameStreams(MAX_AFTER_STREAMS + 1))).toBe(false);
    expect(isTaken(["orders-page", "prices-in-cents", "orders-page"])).toBe(false);
    expect(isTaken(["orders page"])).toBe(false);
    expect(isTaken("orders-page")).toBe(false);
  });

  it("are refused with the reason when one is named twice", () => {
    const read = AfterSchema.safeParse(["orders-page", "orders-page"]);
    expect(read.error?.issues.map(({ message }) => message)).toStrictEqual(["a stream is named twice"]);
  });

  it.each(OPENINGS)(
    "are read back whole from $type, which refuses what is not such a list",
    ({ type, read }) => {
      const said = { type, intent: INTENT, ...(type.includes("Plan") ? { plan: steps } : {}) };
      expect(read.parse(said)).toStrictEqual(said);
      expect(read.parse({ ...said, after })).toStrictEqual({ ...said, after });
      expect(read.safeParse({ ...said, after: [] }).success).toBe(false);
      expect(read.safeParse({ ...said, after: ["orders-page", "orders-page"] }).success).toBe(false);
    },
  );
});
