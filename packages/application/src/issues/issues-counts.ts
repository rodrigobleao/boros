import type { Instant, StreamId } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import type { WorkOfIssue } from "../reports/issue-answer.ts";
import { startOfLastDays } from "../shared/last-days.ts";
import { countWithNoun, keepFirstTextsThatFit } from "../shared/text.ts";

export const DAYS_COUNTED_FOR_ISSUES = 30;
export const MOST_EVENTS_NAMED_OF_A_COUNT = 10;
export const MAX_COUNTS_OF_LOG_CHARS = 20_000;

const NO_CASE_IS_NO_VERDICT =
  "A trouble that these counts and the history of the trunk do not show has no case there. Say so of an issue that is about one, and say what one case would cost: that alone does not make the issue worthless.";

type Body = StoredEvent["body"];

type EventCounted = { readonly name: string; readonly meta: StoredEvent["meta"] };

function describeNewestEvents(events: readonly EventCounted[]): string {
  const newestFirst = events.toSorted((one, other) => other.meta.occurredAt - one.meta.occurredAt);
  const named = newestFirst
    .slice(0, MOST_EVENTS_NAMED_OF_A_COUNT)
    .map(({ meta }) => `${meta.stream} event ${meta.sequence}`);
  const older = events.length - named.length;
  return [...named, ...(older === 0 ? [] : [`${older} older`])].join(", ");
}

function countEachName(events: readonly EventCounted[]): string[] {
  return [...Map.groupBy(events, ({ name }) => name)]
    .sort(([, one], [, other]) => other.length - one.length)
    .map(([name, ofName]) => {
      return `- ${name}: ${countWithNoun(ofName.length, "time")}: ${describeNewestEvents(ofName)}`;
    });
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

function listEventsOfDaysCounted(
  histories: readonly (readonly StoredEvent[])[],
  now: Instant,
): readonly StoredEvent[] {
  const since = startOfLastDays(now, DAYS_COUNTED_FOR_ISSUES);
  return histories.flat().filter(({ meta }) => meta.occurredAt >= since);
}

export function findStreamsHarmedLately(
  trouble: WorkOfIssue["trouble"],
  histories: readonly (readonly StoredEvent[])[],
  now: Instant,
): ReadonlySet<StreamId> {
  if (trouble.kind === "no_case") return new Set();
  const harmed = listEventsOfDaysCounted(histories, now).filter(({ meta }) =>
    trouble.streams.some(({ stream, event }) => stream === meta.stream && event === meta.sequence),
  );
  return new Set(harmed.map(({ meta }) => meta.stream));
}

export function describeCountsOfLog(histories: readonly (readonly StoredEvent[])[], now: Instant): string {
  const events = listEventsOfDaysCounted(histories, now).flatMap(({ body, meta }): EventCounted[] => {
    const name = nameWhatIsCounted(body);
    return name === undefined ? [] : [{ name, meta }];
  });
  const counts = events.length === 0 ? ["- nothing"] : countEachName(events);
  const fitting = keepFirstTextsThatFit(counts, "\n", MAX_COUNTS_OF_LOG_CHARS);
  const leftOut = counts.length - fitting.length;
  return [
    `What the log of the work on this project counts in the last ${DAYS_COUNTED_FOR_ISSUES} days, each with its newest events, by the stream and the number of the event in it:`,
    ...fitting,
    ...(leftOut === 0 ? [] : [`${countWithNoun(leftOut, "rarer count")} left out, for these to fit.`]),
    NO_CASE_IS_NO_VERDICT,
  ].join("\n");
}
