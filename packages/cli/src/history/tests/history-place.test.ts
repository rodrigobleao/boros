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

describe("the lines of the history for a session that reads and gives its place", () => {
  const route = { runtime: "claude", model: "opus" };
  const by = "by claude opus";
  it.each([
    [{ type: "StreamGivingPlace", work: "planning" }, "a planning told to give its place"],
    [
      { type: "PlaceGiven", work: "planning", agentBegan: true, usage: USAGE },
      `a planning gave its place${CONSUMED}`,
    ],
    [{ type: "PlaceTakenAgain", work: "planning", route }, `a planning took a place again, ${by}`],
    [
      { type: "StreamGivingPlace", work: "review", ...run },
      "a review told to give its place, step 2, attempt 2",
    ],
    [{ type: "StreamGivingPlace", work: "review", step: 1 }, "a review told to give its place"],
    [{ type: "StreamGivingPlace", work: "review", attempt: 2 }, "a review told to give its place"],
    [
      { type: "PlaceTakenAgain", work: "review", ...run, route, standsInFor: { runtime: "codex" } },
      `a review took a place again, step 2, attempt 2, ${by}, in place of codex, which was held`,
    ],
  ])("say which session, and by whom it goes on: %j", (body, line) => {
    expect(historyLines(listed([body])).map((shown) => shown.replace(/^\S+ {2}/, ""))).toEqual([line]);
  });
});
