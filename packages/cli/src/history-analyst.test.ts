import { describe, expect, it } from "vitest";
import { historyLines } from "./history.ts";
import { CONSUMED, listed, USAGE } from "./testing/stored-events.ts";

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
