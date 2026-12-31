import { countWithNoun, describeWhyMendWentWhole, oneLine, type StoredEvent } from "@boros/application";
import { shortCommitShown } from "./history-words.ts";

type OfMend = Extract<StoredEvent["body"], { type: "ShortMendOpened" | "MendWent" }>;

export function describeMendOfRefusal(event: OfMend): string {
  if (event.type === "ShortMendOpened") {
    const places = event.lines.map(({ path, line }) => `${oneLine(path)}:${line}`).join(", ");
    return `short mend opened at ${shortCommitShown(event.commit)}, ${countWithNoun(event.lines.length, "line")}: ${places}`;
  }
  return event.way.kind === "short"
    ? "mend went the short way"
    : `mend went the whole way: ${describeWhyMendWentWhole(event.way.why)}`;
}
