import { countWithNoun } from "@boros/application";
import type { Forecast } from "@boros/kernel";
import { costShown } from "../shared/format.ts";

function basisShown({ basis, streams }: Forecast): string {
  switch (basis) {
    case "like_streams":
      return `from ${countWithNoun(streams, "merged stream")} of as many steps`;
    case "all_streams":
      return `from ${countWithNoun(streams, "merged stream")}, scaled by steps`;
    case "policy":
      return "from the budget of the policy";
    case "analyst":
      return "from its analyst";
  }
}

export function forecastShown(forecast: Forecast | undefined): string {
  if (forecast === undefined) return "";
  return `, forecast ${costShown(forecast.costMicroUsd)} for the whole stream ${basisShown(forecast)}`;
}
