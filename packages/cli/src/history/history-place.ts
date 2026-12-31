import type { StoredEvent } from "@boros/application";
import { SESSION_OF_REQUEST } from "./history-invalid-request.ts";
import { byShown } from "./history-routes.ts";
import { type EndedRun, endedRunShown } from "./history-steps.ts";

type GivingOfPlace = Extract<
  StoredEvent["body"],
  { type: "StreamGivingPlace" | "PlaceGiven" | "PlaceTakenAgain" }
>;

type WhereWorkStands = { readonly [Field in keyof EndedRun]?: EndedRun[Field] | undefined };

function whereWorkStandsShown({ step, attempt, base }: WhereWorkStands): string {
  if (step === undefined || attempt === undefined) return "";
  return `, ${endedRunShown({ step, attempt, base })}`;
}

export function describeGivingOfPlace(event: GivingOfPlace): string {
  const session = event.work === undefined ? "run" : SESSION_OF_REQUEST[event.work];
  const where = whereWorkStandsShown(event);
  switch (event.type) {
    case "StreamGivingPlace":
      return `${session} told to give its place${where}`;
    case "PlaceGiven":
      return `${session} gave its place${where}${event.agentBegan ? "" : ", before its agent began"}`;
    case "PlaceTakenAgain":
      return `${session} took a place again${where}, ${byShown(event)}`;
  }
}
