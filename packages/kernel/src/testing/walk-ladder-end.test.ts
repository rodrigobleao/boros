import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { plan, policyWithLadderSoonAtItsEnd } from "./arbitraries.ts";
import { walk } from "./walk.ts";

const WALKS_TO_HEAR_EACH_ANSWER = { numRuns: 5_000, seed: 1 };

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

describe("the walks that a property draws", () => {
  it("ask an analyst at the end of the ladder about each failure that asks one, and take or refuse each of its answers", async () => {
    const ofFewTries = fc.tuple(plan, policyWithLadderSoonAtItsEnd, choices);
    const turns = (await fc.sample(ofFewTries, WALKS_TO_HEAR_EACH_ANSWER)).flatMap(([steps, limits, picks]) =>
      walk(steps, limits, picks, true),
    );
    const askedAbout = turns.flatMap(({ events }) =>
      events.flatMap((event) => (event.type === "AnalystAskedAtLadderEnd" ? [event.feedback.kind] : [])),
    );
    expect([...new Set(askedAbout)].sort()).toEqual([
      "change_refused",
      "conflict",
      "gate_failed",
      "past_limit",
      "run_failed",
    ]);
    const answered = turns.flatMap(({ before, command, events: [first] }) => {
      if (before.status !== "analyzing" || before.question !== "ladder_end") return [];
      return command.type === "ReportAnalysis" && first ? [`${command.outcome.kind}: ${first.type}`] : [];
    });
    expect([...new Set(answered)].sort()).toEqual([
      "end: AnalystFailed",
      "failed: AnalystFailed",
      "failed: PlaceGiven",
      "go_on_anew: AnalystFailed",
      "go_on_anew: AnalystSaidGoOnAtLadderEnd",
      "invalid_request: RequestCalledInvalid",
      "postponed: AnalystPostponed",
      "replan: AnalystFailed",
      "replan: AnalystSaidReplan",
      "stop: AnalystSaidStopAtLadderEnd",
    ]);
  });
});
