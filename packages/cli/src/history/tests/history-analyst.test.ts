import { describe, expect, it } from "vitest";
import { CONSUMED, listed, USAGE } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

const until = Date.UTC(2023, 10, 15, 8, 30);
const PASSED = { costMicroUsd: 27_350_000, basis: "all_streams", streams: 3 };
const ROUTE = { runtime: "claude", model: "opus" };
const OTHER = { runtime: "codex", model: "large", effort: "high" };
const putOff = {
  type: "AnalystPostponed",
  runtime: "claude",
  until,
  why: "The quota is spent.",
  usage: USAGE,
};

describe("the analyst of a stream that passed its forecast, in the history of the stream", () => {
  it.each([
    [
      "that it was asked, at what spending, past which forecast and by whom",
      { type: "AnalystAsked", spentMicroUsd: 27_900_000, forecast: PASSED, route: ROUTE },
      "analyst asked, $27.90 spent, forecast $27.35 for the whole stream from 3 merged streams, scaled by steps, by claude opus",
    ],
    [
      "the new forecast that it gave and why, on one line",
      {
        type: "AnalystSaidGoOn",
        forecast: { costMicroUsd: 41_000_000, basis: "analyst", streams: 0 },
        why: "One step is left.\nIt is small.",
        usage: USAGE,
      },
      `analyst said to go on, forecast $41.00 for the whole stream from its analyst: One step is left. It is small.${CONSUMED}`,
    ],
    [
      "that it asked for a new plan of the rest and why, on one line",
      { type: "AnalystSaidReplan", why: "Both steps left change\nthe same page.", usage: USAGE },
      `analyst said to plan the rest again: Both steps left change the same page.${CONSUMED}`,
    ],
    [
      "that it ended the stream and its reason, on one line",
      { type: "AnalystSaidEnd", why: "What is left costs more\nthan it is worth.", usage: USAGE },
      `analyst said to end the stream: What is left costs more than it is worth.${CONSUMED}`,
    ],
    [
      "why its answer was not used, on one line",
      { type: "AnalystFailed", why: "The analyst ended\nwithout an answer.", usage: USAGE },
      `analyst gave no answer that could be used: The analyst ended without an answer.${CONSUMED}`,
    ],
    [
      "which runtime put it off, until when and why",
      putOff,
      `analyst postponed, claude until 2023-11-15T08:30:00.000Z: The quota is spent.${CONSUMED}`,
    ],
    [
      "which model was put off, when it was only one",
      { ...putOff, model: "opus" },
      `analyst postponed, claude opus until 2023-11-15T08:30:00.000Z: The quota is spent.${CONSUMED}`,
    ],
    [
      "both routes, when it was asked on the one used while its own is held",
      { type: "AnalystAsked", spentMicroUsd: 27_900_000, forecast: PASSED, route: OTHER, standsInFor: ROUTE },
      "analyst asked, $27.90 spent, forecast $27.35 for the whole stream from 3 merged streams, scaled by steps, by codex large high, in place of claude opus, which was held",
    ],
    [
      "both routes, when its own put it off and the other is asked next",
      { ...putOff, model: "opus", movesTo: { route: OTHER, standsInFor: ROUTE } },
      `analyst postponed, claude opus until 2023-11-15T08:30:00.000Z, next by codex large high, in place of claude opus, which was held: The quota is spent.${CONSUMED}`,
    ],
    [
      "that its own route is asked next, when the other put it off",
      { ...putOff, runtime: "codex", movesTo: { route: ROUTE } },
      `analyst postponed, codex until 2023-11-15T08:30:00.000Z, next by claude opus: The quota is spent.${CONSUMED}`,
    ],
  ])("says %s", (_what, body, line) => {
    expect(historyLines(listed([body]))).toEqual([`2023-11-14T22:14:20.000Z  ${line}`]);
  });
});

describe("the analyst of a step that used every rung of the ladder, in the history of the stream", () => {
  it.each([
    [
      "that it was asked, of which step, after which failure and by whom",
      {
        type: "AnalystAskedAtLadderEnd",
        step: 1,
        feedback: { kind: "gate_failed", gate: "tests", detail: "1 failed" },
        route: ROUTE,
      },
      "analyst asked, step 2 used every rung of the ladder, after a gate that refused, by claude opus",
    ],
    [
      "that it was asked after a clash with the trunk",
      { type: "AnalystAskedAtLadderEnd", step: 0, feedback: { kind: "conflict" }, route: OTHER },
      "analyst asked, step 1 used every rung of the ladder, after a trunk that took the same lines, by codex large high",
    ],
    [
      "that the step goes on and why, on one line",
      { type: "AnalystSaidGoOnAtLadderEnd", why: "Each round was refused\non other lines.", usage: USAGE },
      `analyst said to go on, with every attempt at the step anew: Each round was refused on other lines.${CONSUMED}`,
    ],
    [
      "that a person has to look and why, on one line",
      { type: "AnalystSaidStopAtLadderEnd", why: "The same line is refused\nin every round.", usage: USAGE },
      `analyst said to stop for a person: The same line is refused in every round.${CONSUMED}`,
    ],
    [
      "that the new plan it asked for is planned from which step and by whom",
      {
        type: "ReplanningStarted",
        step: 1,
        feedback: {
          kind: "asked_by_analyst",
          why: "The step asks for two things.",
          ladderEndedOn: { kind: "run_failed", why: "It gave up." },
        },
        route: ROUTE,
      },
      "planning again from step 2, after its analyst asked for it, by claude opus",
    ],
  ])("says %s", (_what, body, line) => {
    expect(historyLines(listed([body]))).toEqual([`2023-11-14T22:14:20.000Z  ${line}`]);
  });
});
