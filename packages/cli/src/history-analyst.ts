import { oneLine, type StoredEvent } from "@boros/application";
import { costShown } from "./format.ts";
import { forecastShown } from "./history-forecast.ts";
import { byShown, heldShown, nextShown } from "./history-routes.ts";

type AnalystEvent = Extract<
  StoredEvent["body"],
  {
    type:
      | "AnalystAsked"
      | "AnalystSaidGoOn"
      | "AnalystSaidReplan"
      | "AnalystSaidEnd"
      | "AnalystFailed"
      | "AnalystPostponed";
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
    case "AnalystFailed":
      return `analyst gave no answer that could be used: ${oneLine(event.why)}`;
    case "AnalystPostponed":
      return `analyst postponed, ${heldShown(event)} until ${new Date(event.until).toISOString()}${nextShown(event.movesTo)}: ${oneLine(event.why)}`;
  }
}
