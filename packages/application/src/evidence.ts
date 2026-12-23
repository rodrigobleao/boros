import { type Instant, InstantSchema, MS_PER_DAY, MS_PER_MINUTE, type ProjectId } from "@boros/kernel";
import { clipTo } from "./ask-runtime.ts";
import { ownOpening, stateOf } from "./history.ts";
import type { StoredEvent } from "./ports.ts";
import { reportOf } from "./report.ts";
import { summaryOf } from "./summary.ts";

/**
 * The most characters of what boros measured that a proposer is given: some fifteen hundred
 * tokens, which is room for forty facts or so. What does not fit is left out, and the text says so.
 */
export const MAX_EVIDENCE_CHARS = 6_000;

/**
 * How many days back the evidence looks: a week holds enough work to tell a habit from an accident,
 * and little enough that what it tells of is still how the project works.
 */
export const EVIDENCE_DAYS = 7;

/** A fact is one line. A longer one is what a gate printed, and its start says which gate and why. */
const MAX_FACT_CHARS = 300;

/** What starts each fact in the text, so that a proposer copies a fact and not the mark before it. */
const FACT_MARK = "- ";

/**
 * What boros measured in the work of a project, for whoever proposes what to improve: facts that a
 * program read from the log, one a line. No model writes any of it.
 */
export type Evidence = {
  /** Every fact, in the order of the text, without the mark that starts its line. */
  readonly facts: readonly string[];
  /** How many of the facts tell of something that went wrong or cost more than it had to. */
  readonly signals: number;
  /** The text that a proposer is given: a line that says what it is and since when, then the facts. */
  readonly text: string;
};

function oneLine(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim();
}

/** One thing that was seen: what, in which stream when its fact names the streams, and what it said when it said something. */
type Seen = { readonly what: string; readonly stream?: string; readonly said?: string };

/** What was seen more than once, counted: how many times, in which streams, and what the first of them said. */
function counted(seen: readonly Seen[]) {
  const byWhat = new Map<string, Seen[]>();
  for (const each of seen) byWhat.set(each.what, [...(byWhat.get(each.what) ?? []), each]);
  return [...byWhat].map(([what, all]) => ({
    what,
    times: all.length,
    streams: [...new Set(all.map((each) => each.stream))].sort().join(", "),
    first: all[0]?.said,
  }));
}

/** What the events of the window tell that the summary and the report do not count by name. */
function toldBy(events: readonly StoredEvent[]): string[] {
  const refused: Seen[] = [];
  const repeated: Seen[] = [];
  const rescued: Seen[] = [];
  const found: Seen[] = [];
  for (const { body, meta } of events) {
    const { stream } = meta;
    if (body.type === "GatesFailed") refused.push({ what: body.gate, stream });
    if (body.type === "StepRetryGranted") repeated.push({ what: `${stream} after ${body.feedback.kind}` });
    if (body.type === "StepRetryGranted" && body.rescue) rescued.push({ what: stream });
    if (body.type !== "ReviewRejected") continue;
    for (const finding of body.findings) found.push({ what: finding.path, stream, said: finding.problem });
  }
  return [
    ...counted(refused).map(
      (each) => `gate: ${each.what} refused work ${each.times} times, in ${each.streams}`,
    ),
    ...counted(repeated).map((each) => `again: a run of ${each.what} was repeated ${each.times} times`),
    ...counted(rescued).map((each) => `rescue: ${each.what} was handed to the rescue`),
    ...counted(found).map(
      (each) =>
        `review: ${each.times} findings in ${each.what}, in ${each.streams}. The first: ${each.first}`,
    ),
  ];
}

/** The streams that boros opened for itself in the window, and where each one is now. */
function ownIn(histories: readonly (readonly StoredEvent[])[], since: Instant): string[] {
  return histories.flatMap((history) => {
    const opened = ownOpening(history);
    if (opened === undefined || opened.meta.occurredAt < since) return [];
    const state = stateOf(history);
    const where = state.status === "parked" ? `parked, ${state.reason}` : state.status;
    return [`own: boros asked for ${opened.meta.stream} by itself, and it is ${where}`];
  });
}

/** How the work went as a whole, in the numbers that the report already counts. */
function numbersOf(histories: readonly (readonly StoredEvent[])[], since: Instant): string[] {
  const report = reportOf(histories, since);
  const { sessionsPerMerged: sessions, msToMerge } = report;
  const median =
    msToMerge === undefined
      ? []
      : [
          `numbers: a stream took ${sessions} sessions and ${Math.round(msToMerge / MS_PER_MINUTE)} minutes to the trunk, at the median`,
        ];
  return [
    `numbers: ${report.streams} streams, ${report.merged} in the trunk, ${report.open} under way`,
    ...median,
    `numbers: ${report.steps} steps committed, ${report.stepsAtFirstRun} at their first run`,
    `numbers: ${report.reviewed} changes read, ${report.approvedAtFirstReading} approved at the first reading`,
  ];
}

/** The text of the facts that are kept, with a last line that says how many were not. */
function textOf(heading: string, kept: readonly string[], left: number): string {
  const more = left === 0 ? [] : [`(${left} more facts did not fit)`];
  return [heading, ...kept.map((fact) => `${FACT_MARK}${fact}`), ...more].join("\n");
}

/**
 * Where the evidence starts: so many whole days before the day of an instant. It moves once a day,
 * so that everything read on one day is read over the same window.
 */
function windowBefore(now: Instant): Instant {
  const day = Math.floor(now / MS_PER_DAY);
  return InstantSchema.parse(Math.max(0, day - EVIDENCE_DAYS) * MS_PER_DAY);
}

/**
 * What boros measured in the work of a project over the last days, from the events of its streams.
 * The same events on the same day give the same text: the facts are sorted, and nothing in them
 * says when the text was made. What does not fit is left out from the end, the numbers first. Each
 * history is the events of one stream, in order.
 */
export function evidenceOf(
  project: ProjectId,
  histories: readonly (readonly StoredEvent[])[],
  now: Instant,
): Evidence {
  const since = windowBefore(now);
  const summary = summaryOf(histories, since, now);
  const events = histories.flat().filter(({ meta }) => meta.occurredAt >= since);
  const signals = [
    ...summary.stopped.map((each) => `parked: ${each.stream}, ${each.reason}. ${each.detail}`),
    ...summary.waiting.map((each) => `parked: ${each.stream}, needs_authorization. ${each.detail}`),
    ...toldBy(events),
    ...summary.checksThatChangedTheirMind.map(
      (each) => `flaky: ${each.gate} refused work and passed when asked again, ${each.times} times`,
    ),
    ...summary.assumptions.flatMap((each) =>
      each.assumptions.map((said) => `assumed: ${each.stream}: ${said}`),
    ),
  ].sort();
  const all = [...signals, ...ownIn(histories, since), ...numbersOf(histories, since)].map((fact) =>
    clipTo(oneLine(fact), MAX_FACT_CHARS),
  );
  const heading = `What boros measured in the work of the project ${project} in the last ${EVIDENCE_DAYS} days, one fact a line:`;
  const textWith = (kept: number) => textOf(heading, all.slice(0, kept), all.length - kept);
  // The most facts that fit: with one fact less the text is never longer, so the last count that fits is the one.
  const kept = all.findLastIndex((_, index) => textWith(index + 1).length <= MAX_EVIDENCE_CHARS) + 1;
  return { facts: all.slice(0, kept), signals: signals.length, text: textWith(kept) };
}
