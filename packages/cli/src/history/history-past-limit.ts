import type { StoredEvent } from "@boros/application";
import { durationShown } from "../shared/format.ts";

type RunPastLimit = Extract<StoredEvent["body"], { type: "RunPastLimit" }>;

export function describeWhereTimeOfRunWent({ timeWentTo, usage }: RunPastLimit): string {
  const { commandsMs, durationMs } = usage;
  switch (timeWentTo) {
    case "commands": {
      const howLong =
        commandsMs === undefined ? "" : ` (${durationShown(commandsMs)} of ${durationShown(durationMs)})`;
      return `most of its time went to commands and waiting${howLong}`;
    }
    case "model":
      return "most of its time went to the model";
    case "not_known":
      return "where its time went is not known";
  }
}
