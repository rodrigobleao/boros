import { describe, expect, it } from "vitest";
import { StreamEventSchema } from "../../state/events.ts";
import type { StreamState } from "../../state/state.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { approved, passedHere, planned, rebasedAs, reviewing, told } from "../../testing/telling.ts";
import { commitNumber } from "../../testing/walk.ts";
import { evolve } from "../evolve.ts";

const REBASED = commitNumber(9);
const fold = (state: StreamState, ...events: object[]) =>
  events.map((event) => StreamEventSchema.parse(event)).reduce(evolve, state);

describe("the gates of this machine passed", () => {
  it("say how the mend went on top of the trunk, for a stream that goes back to them with one open", () => {
    const askedAgain = fold(
      told(TEST_POLICY, reviewing(), approved, rebasedAs(REBASED)).after,
      { type: "GatesFailed", purpose: "integration", gate: "mutation", detail: "1 went unnoticed." },
      {
        type: "ShortMendOpened",
        commit: REBASED,
        lines: [{ path: "src/price.ts", line: 1, wrong: "`round();` left out" }],
      },
      { type: "StreamParked", reason: "broken_after_rebase", detail: "The gate refused it." },
      { type: "StreamResumed" },
    );
    const mendWent = { kind: "whole", why: { kind: "not_only_tests" } };
    expect(told(TEST_POLICY, askedAgain, { ...passedHere, mendWent }).events).toStrictEqual([
      { type: "MendWent", way: mendWent },
      { type: "ChecksAwaited", purpose: "integration" },
    ]);
  });

  it.each(["GatesPassed", "ChecksAwaited"])(
    "leave a stream whose log makes no sense with nothing of a mend: %s",
    (type) => {
      expect(fold(planned(), { type, purpose: "step" })).toStrictEqual({
        status: "inconsistent",
        event: type,
        previous: "ready",
      });
    },
  );
});
