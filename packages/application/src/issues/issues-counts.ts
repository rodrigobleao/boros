import { type Instant, MS_PER_DAY } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import { countWithNoun } from "../shared/text.ts";

export const DAYS_COUNTED_FOR_ISSUES = 30;

const NO_CASE_IS_NO_VERDICT =
  "A trouble that these counts and the history of the trunk do not show has no case there. Say so of an issue that is about one, and say what one case would cost: that alone does not make the issue worthless.";

type Body = StoredEvent["body"];

function countEachName(names: readonly string[]): string[] {
  const counted = new Map<string, number>();
  for (const name of names) counted.set(name, (counted.get(name) ?? 0) + 1);
  return [...counted]
    .sort(([, one], [, other]) => other - one)
    .map(([name, count]) => `- ${name}: ${countWithNoun(count, "time")}`);
}

function nameWhatIsCounted(body: Body): string | undefined {
  switch (body.type) {
    case "StreamParked":
      return `a stream parked as ${body.reason}`;
    case "GatesFailed":
      return `work refused by the gate ${body.gate}`;
    case "GatesAskedAgain":
      return `work refused by the gate ${body.gate}, which was asked again of the same work`;
    case "TrunkPassed":
      return "the trunk read and found good";
    case "TrunkFailed":
      return `the trunk read and refused by the gate ${body.gate}`;
    case "TrunkAskedAgain":
      return `the trunk refused by the gate ${body.gate}, which was asked again`;
    case "TrunkUnread":
      return "the trunk that could not be read";
    default:
      return undefined;
  }
}

export function describeCountsOfLog(histories: readonly (readonly StoredEvent[])[], now: Instant): string {
  const since = now - DAYS_COUNTED_FOR_ISSUES * MS_PER_DAY;
  const names = histories
    .flat()
    .filter(({ meta }) => meta.occurredAt >= since)
    .flatMap(({ body }) => nameWhatIsCounted(body) ?? []);
  const counts = names.length === 0 ? ["- nothing"] : countEachName(names);
  return [
    `What the log of the work on this project counts in the last ${DAYS_COUNTED_FOR_ISSUES} days:`,
    ...counts,
    NO_CASE_IS_NO_VERDICT,
  ].join("\n");
}
