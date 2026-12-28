import { oneLine, type StoredEvent } from "@boros/application";
import { costShown } from "../shared/format.ts";
import { forecastShown } from "./history-forecast.ts";
import { byShown, heldShown, nextShown, routeShown } from "./history-routes.ts";
import { FAILURE_IN_WORDS } from "./history-words.ts";

type AnalystEvent = Extract<
  StoredEvent["body"],
  {
    type:
      | "AnalystAsked"
      | "AnalystSaidGoOn"
      | "AnalystSaidReplan"
      | "AnalystSaidEnd"
      | "AnalystFailed"
      | "AnalystPostponed"
      | "AnalystAskedAtLadderEnd"
      | "AnalystSaidGoOnAtLadderEnd"
      | "AnalystSaidStopAtLadderEnd";
  }
>;

export function analystSaidShown(event: AnalystEvent): string {
  switch (event.type) {
    case "AnalystAsked":
      return `analyst asked, ${costShown(event.spentMicroUsd)} spent${forecastShown(event.forecast)}, ${byShown(event)}`;
    case "AnalystSaidGoOn":
      return `analyst said to go on${forecastShown(event.forecast)}: ${oneLine(event.why)}`;
    case "AnalystSaidReplan":
      return `analyst said to plan the rest again: ${oneLine(event.why)}`;
    case "AnalystSaidEnd":
      return `analyst said to end the stream: ${oneLine(event.why)}`;
    case "AnalystAskedAtLadderEnd":
      return `analyst asked, step ${event.step + 1} used every rung of the ladder, after ${FAILURE_IN_WORDS[event.feedback.kind]}, by ${routeShown(event.route)}`;
    case "AnalystSaidGoOnAtLadderEnd":
      return `analyst said to go on, with every attempt at the step anew: ${oneLine(event.why)}`;
    case "AnalystSaidStopAtLadderEnd":
      return `analyst said to stop for a person: ${oneLine(event.why)}`;
    case "AnalystFailed":
      return `analyst gave no answer that could be used: ${oneLine(event.why)}`;
    case "AnalystPostponed":
      return `analyst postponed, ${heldShown(event)} until ${new Date(event.until).toISOString()}${nextShown(event.movesTo)}: ${oneLine(event.why)}`;
  }
}
