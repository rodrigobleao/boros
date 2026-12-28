import { describe, expect, it } from "vitest";
import { CONSUMED, listed, USAGE } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

const WHEN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z {2}/;
const UNTIL_MS = 1_700_003_600_000;
const UNTIL = "2023-11-14T23:13:20.000Z";

const OPUS = { runtime: "claude", model: "opus", effort: "high" };
const SONNET = { runtime: "claude", model: "sonnet", effort: "medium", variant: "fast" };

/** What one event says, without when it happened. */
function saidBy(body: unknown): string {
  const [line] = historyLines(listed([body]));
  return (line ?? "").replace(WHEN, "");
}

/** A refusal for the limit of one model, as the event of a planning or of a run put off says it. */
const ofOpus = { runtime: "claude", model: "opus", until: UNTIL_MS, why: "no quota", usage: USAGE };
const reviewPostponed = {
  type: "ReviewPostponed",
  round: 1,
  runtime: "claude",
  until: UNTIL_MS,
  why: "no\nquota",
  usage: USAGE,
};

describe("what the history of a stream says of work that waits for one model, and of where it goes meanwhile", () => {
  it.each([
    [
      "planning that was put off for the limit of one model, and which model",
      { type: "PlanningPostponed", ...ofOpus },
      `planning postponed, claude opus until ${UNTIL}: no quota${CONSUMED}`,
    ],
    [
      "a run that was put off for the limit of one model, and which model",
      { type: "RunPostponed", step: 1, attempt: 2, ...ofOpus },
      `run postponed, step 2, attempt 2, claude opus until ${UNTIL}: no quota${CONSUMED}`,
    ],
    [
      "a review that goes to the route used while its own is held, and which model is held",
      { ...reviewPostponed, model: "opus", movesTo: { route: SONNET, standsInFor: OPUS } },
      `review postponed, round 1, claude opus until ${UNTIL}, next by claude sonnet medium fast, in place of claude opus high, which was held: no quota${CONSUMED}`,
    ],
    [
      "a review that comes back to its own route, which is asked next",
      { ...reviewPostponed, model: "sonnet", movesTo: { route: OPUS } },
      `review postponed, round 1, claude sonnet until ${UNTIL}, next by claude opus high: no quota${CONSUMED}`,
    ],
  ])("says %s", (_what, body, expected) => {
    expect(saidBy(body)).toBe(expected);
  });
});
