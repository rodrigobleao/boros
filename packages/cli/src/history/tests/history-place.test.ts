import { describe, expect, it } from "vitest";
import { COMMIT, CONSUMED, listed, USAGE } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

const run = { step: 1, attempt: 2 };
const given = { type: "PlaceGiven", ...run, agentBegan: true, usage: USAGE };

describe("the lines of the history for a run that gives its place", () => {
  it.each([
    [{ type: "StreamGivingPlace", ...run }, "run told to give its place, step 2, attempt 2"],
    [given, `run gave its place, step 2, attempt 2${CONSUMED}`],
    [{ ...given, base: COMMIT }, `run gave its place, step 2, attempt 2, base 0123456789${CONSUMED}`],
    [
      { type: "PlaceGiven", ...run, agentBegan: false },
      "run gave its place, step 2, attempt 2, before its agent began",
    ],
  ])("say which run, and whether its agent had begun: %j", (body, line) => {
    expect(historyLines(listed([body])).map((shown) => shown.replace(/^\S+ {2}/, ""))).toEqual([line]);
  });
});
