import { describe, expect, it } from "vitest";
import { StreamIdSchema } from "../../shared/ids.ts";
import { ABSENT } from "../../state/state.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { FORECAST_OF_TEST_POLICY } from "../../testing/telling.ts";
import { apply } from "../../testing/walk.ts";
import { PlanSchema } from "../plan.ts";
import { NO_USAGE } from "../run.ts";

const intent = "Sell books.";
const steps = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);
const replaces = StreamIdSchema.parse("orders-page");
const forecast = FORECAST_OF_TEST_POLICY;

const OPENINGS = [
  { command: { type: "OpenStream", intent }, event: { type: "StreamOpened", intent } },
  {
    command: { type: "PlanStream", intent, plan: steps },
    event: { type: "StreamPlanned", intent, plan: steps, forecast },
  },
] as const;

describe("a request that names the stream it replaces", () => {
  it.each(OPENINGS)("says so in the first event that $command.type decides", ({ command, event }) => {
    const { events } = apply(ABSENT, { ...command, replaces }, TEST_POLICY);
    expect(events).toStrictEqual([{ ...event, replaces: "orders-page" }]);
  });

  it.each(OPENINGS)("leaves no such field in the event of $command.type when it names none", (opening) => {
    for (const unnamed of [{}, { replaces: undefined }]) {
      const { events } = apply(ABSENT, { ...opening.command, ...unnamed }, TEST_POLICY);
      expect(events).toStrictEqual([opening.event]);
    }
  });

  it.each(OPENINGS)("leaves the stream that $command.type opens in the state of any other", ({ command }) => {
    const replacing = apply(ABSENT, { ...command, replaces }, TEST_POLICY).after;
    expect(replacing).toStrictEqual(apply(ABSENT, command, TEST_POLICY).after);
  });

  it("says it on the opening alone: the plan that a planner writes for it does not", () => {
    const opened = apply(ABSENT, { type: "OpenStream", intent, replaces }, TEST_POLICY);
    const planning = apply(opened.after, { type: "StartWork" }, TEST_POLICY);
    const outcome = { kind: "planned" as const, plan: steps, assumptions: [] };
    const report = { type: "ReportPlan", ask: 1, outcome, usage: NO_USAGE } as const;
    expect(apply(planning.after, report, TEST_POLICY).events).toStrictEqual([
      { type: "StreamPlanned", intent, plan: steps, assumptions: [], usage: NO_USAGE, forecast },
    ]);
  });
});
