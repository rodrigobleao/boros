import { describe, expect, it } from "vitest";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { approved, rebasedAs, reviewing, told } from "../../testing/telling.ts";
import { commitNumber } from "../../testing/walk.ts";
import { StreamEventSchema } from "../events.ts";

const HEAD = commitNumber(9);
const TRUNK = commitNumber(8);

const integrating = told(TEST_POLICY, reviewing(), approved).after;

describe("a stream that was put on top of the trunk", () => {
  it("holds in the log the trunk commit that was reported under its new head", () => {
    const report = {
      type: "ReportIntegration",
      ask: 0,
      outcome: { kind: "rebased", head: HEAD, onto: TRUNK },
    };
    const { events } = told(TEST_POLICY, integrating, report);

    expect(events).toStrictEqual([{ type: "StreamRebased", head: HEAD, onto: TRUNK }]);
    expect(events.map((event) => StreamEventSchema.parse(event))).toStrictEqual(events);
  });

  it("holds no such key when none was reported, as for a branch that something else moved", () => {
    const { events } = told(TEST_POLICY, integrating, rebasedAs(HEAD));

    expect(events).toStrictEqual([{ type: "StreamRebased", head: HEAD }]);
  });

  it("goes on in the same way whether it was reported or not", () => {
    const report = {
      type: "ReportIntegration",
      ask: 0,
      outcome: { kind: "rebased", head: HEAD, onto: TRUNK },
    };

    expect(told(TEST_POLICY, integrating, report).after).toStrictEqual(
      told(TEST_POLICY, integrating, rebasedAs(HEAD)).after,
    );
  });
});
