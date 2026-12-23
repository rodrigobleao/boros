import { type Instant, InstantSchema, MS_PER_DAY, MS_PER_MINUTE, type ProjectId } from "@boros/kernel";
import { clipTo } from "./ask-runtime.ts";
import { FACT_MARK, fitted, SHARE_PERCENT } from "./evidence-room.ts";
import { ownOpening, sessionsOf, stateOf } from "./history.ts";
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

/** A fact is one line, and short enough for a stream to keep it as what its request rests on. */
const MAX_FACT_CHARS = 300;

/** How much a fact repeats of what a gate printed, a reviewer found or a run said: its first words. */
const MAX_SAID_CHARS = 160;

/** What a planner took for granted is a lead and no more: a few of them are enough. */
const MAX_ASSUMED = 6;

/** A stream that goes well has a run for each step, and besides them one planning and one reading. */
const SESSIONS_BESIDE_THE_STEPS = 2;

/**
 * What boros measured in the work of a project, for whoever proposes what to improve: facts that a
 * program read from the log, one a line. No model writes any of it.
 */
export type Evidence = {
  /** Every fact of the text, in its order, without the mark that starts its line. */
  readonly facts: readonly string[];
  /** How many facts tell of something that went wrong or cost more than it had to, in the text or not. */
  readonly signals: number;
  /** The text that a proposer is given: a line that says what it is and over how long, then the facts. */
  readonly text: string;
};

type History = readonly StoredEvent[];

/** The facts of one kind, each with what ranks it among them: the greater comes first. */
type Ranked = ReadonlyMap<string, number>;

/** A whole fact, on one line and no longer than a fact may be. */
function fact(text: string): string {
  return clipTo(text.replaceAll(/\s+/g, " ").trim(), MAX_FACT_CHARS);
}

/** The first words of what somebody or something said, on one line. */
function said(text: string): string {
  return clipTo(text.replaceAll(/\s+/g, " ").trim(), MAX_SAID_CHARS);
}

/** A count with what it counts, which is one thing or several. */
function some(count: number, thing: string): string {
  return `${count} ${thing}${count === 1 ? "" : "s"}`;
}

/** The facts of a kind in their order: the greatest rank first, and among equals by their words. */
function inOrder(facts: Ranked): string[] {
  return [...facts.keys()].sort().sort((one, other) => (facts.get(other) ?? 0) - (facts.get(one) ?? 0));
}

/** What is said of a stream that the trunk refused because other work changed the same lines first. */
const CLASH = "a stream met other work in the trunk and was put on top of it";

/** One thing that happened: what, in which stream, what was said then, and when. */
type Seen = { readonly what: string; readonly stream: string; readonly said: string; readonly at: number };

/** The same thing, counted: how many times, in which streams, and what was said the last time, and when. */
type Counted = Seen & { readonly times: number; readonly streams: ReadonlySet<string> };

/** What happened more than once, counted. It is given in the order of time, so the last one seen is the last. */
function counted(seen: readonly Seen[]): Counted[] {
  const byWhat = new Map<string, Counted>();
  for (const each of seen) {
    const before = byWhat.get(each.what);
    const streams = new Set([...(before?.streams ?? []), each.stream]);
    byWhat.set(each.what, { ...each, times: (before?.times ?? 0) + 1, streams });
  }
  return [...byWhat.values()];
}

/**
 * What the events of the window tell, each under the name of what caused it: a gate, a file, a
 * reason. A run that was repeated is no fact by itself: it is told with the gate that refused its
 * work or the file a review found a problem in, and counted over all streams when it names neither.
 */
function seenIn(events: History) {
  const parked: Seen[] = [];
  const refused: Seen[] = [];
  const found: Seen[] = [];
  const repeated: Seen[] = [];
  const rescued = new Set<string>();
  for (const { body, meta } of events) {
    const { stream, occurredAt: at } = meta;
    const seen = (what: string, words = ""): Seen => ({ what, stream, said: words, at });
    switch (body.type) {
      case "StreamParked":
        // A change that ended above what its request lets into the trunk went as it was asked: nothing went wrong.
        if (body.reason !== "needs_authorization")
          parked.push(seen(`${stream}, ${body.reason}`, body.detail));
        break;
      case "GatesFailed":
        refused.push(seen(body.gate, body.detail));
        break;
      case "RunFailed":
        repeated.push(seen(`a run ended without its work: ${said(body.why)}`));
        break;
      case "ReviewRejected":
        found.push(...body.findings.map((finding) => seen(finding.path, finding.problem)));
        break;
      case "StepRetryGranted":
        if (body.feedback.kind === "conflict") repeated.push(seen(CLASH));
        if (body.rescue) rescued.add(stream);
        break;
      default:
    }
  }
  // The streams in which something went wrong after their plan: what their planners took for granted is a lead.
  const troubled = new Set([...[...parked, ...found].map((each) => each.stream), ...rescued]);
  return { parked, refused, found, repeated, rescued, troubled };
}

/** The facts of the things that were counted, ranked by how many times each happened. */
function byTimes(seen: readonly Seen[], told: (each: Counted) => string): [string, number][] {
  return counted(seen).map((each) => [fact(told(each)), each.times]);
}

/**
 * The streams of the window that took more sessions than their steps ask for when all goes well,
 * the ones that took the most first: each of those sessions is a run, a planning or a reading that
 * had to be done again.
 */
function longIn(histories: readonly History[], since: Instant): Ranked {
  return new Map(
    histories.flatMap((history): [string, number][] => {
      const instants = history.map((event) => event.meta.occurredAt);
      const planned = history.findLast(({ body }) => body.type === "StreamPlanned")?.body;
      const steps = planned?.type === "StreamPlanned" ? planned.plan.length : 0;
      const sessions = sessionsOf(history);
      if (Math.min(...instants) < since || sessions <= steps + SESSIONS_BESIDE_THE_STEPS) return [];
      const minutes = Math.round((Math.max(...instants) - Math.min(...instants)) / MS_PER_MINUTE);
      const told = `long: ${history[0]?.meta.stream} took ${sessions} sessions and ${some(minutes, "minute")} for ${some(steps, "step")}, and is ${stateOf(history).status}`;
      return [[fact(told), sessions]];
    }),
  );
}

/** The streams that boros opened for itself in the window, the newest first, and where each one is now. */
function ownIn(histories: readonly History[], since: Instant): Ranked {
  return new Map(
    histories.flatMap((history): [string, number][] => {
      const opened = ownOpening(history);
      if (opened === undefined || opened.meta.occurredAt < since) return [];
      const state = stateOf(history);
      const where = state.status === "parked" ? `parked, ${state.reason}` : state.status;
      const told = `own: boros asked for ${opened.meta.stream} by itself, and it is ${where}`;
      return [[fact(told), opened.meta.occurredAt]];
    }),
  );
}

/** How the work went as a whole, in the numbers that the report already counts. */
function numbersOf(histories: readonly History[], since: Instant): string[] {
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

/** What says, at the end of the text, how many facts are not in it. */
function leftOut(facts: number): string {
  return `(${facts} more facts did not fit)`;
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
 * The facts come kind by kind, what tells the most first: the streams that were parked, but for the
 * ones whose change ended above what their request lets into the trunk, the gates
 * that refused work, by name, what reviews found, by file, the streams handed to the rescue, the
 * ones that took the most sessions, the work that was done again for a reason that names no gate
 * and no file, what boros asked for itself, the numbers
 * of the report, and last what planners took for granted in streams where something then went
 * wrong. Each kind has its share of the room. The same events on the same day give the same text:
 * the facts of a kind are ranked and then sorted, and nothing says when the text was made. Each
 * history is the events of one stream, in order.
 *
 * A stream that boros opens for itself keeps the facts it rests on word for word, and a request
 * that rests only on facts that a stream already has is not made again. So the words of a fact are
 * not free to change: after a change, a request may be made once more that an older stream rests
 * on in the old words.
 */
export function evidenceOf(project: ProjectId, histories: readonly History[], now: Instant): Evidence {
  const since = windowBefore(now);
  const summary = summaryOf(histories, since, now);
  const inTime = (one: StoredEvent, other: StoredEvent) => one.meta.occurredAt - other.meta.occurredAt;
  const seen = seenIn(
    histories
      .flat()
      .filter(({ meta }) => meta.occurredAt >= since)
      .sort(inTime),
  );
  const parked = counted(seen.parked).map((each): [string, number] => [
    fact(`parked: ${each.what}, ${some(each.times, "time")}. The last time: ${said(each.said)}`),
    each.at,
  ]);
  const gates = byTimes(
    seen.refused,
    (each) =>
      `gate: ${each.what} refused work ${some(each.times, "time")} in ${some(each.streams.size, "stream")}. The last time: ${said(each.said)}`,
  );
  const flaky = summary.checksThatChangedTheirMind.map((each): [string, number] => [
    fact(
      `flaky: ${each.gate} refused work ${some(each.times, "time")} in ${some(each.streams.length, "stream")}, and passed when asked again on the same work`,
    ),
    each.times,
  ]);
  const reviews = byTimes(
    seen.found,
    (each) =>
      `review: ${some(each.times, "finding")} in ${each.what}, in ${some(each.streams.size, "stream")}. The last one: ${said(each.said)}`,
  );
  const rescued = [...seen.rescued].map((stream) => `rescue: ${stream} was handed to the rescue`);
  const repeated = byTimes(
    seen.repeated,
    (each) => `again: ${some(each.times, "time")} in ${some(each.streams.size, "stream")}, ${each.what}`,
  );
  // The first thing that each planner took for granted comes before the second of any: a few lines tell of several streams.
  const assumed = summary.assumptions
    .filter((each) => seen.troubled.has(each.stream))
    .flatMap((each) =>
      each.assumptions.map((taken, index): [string, number] => [
        fact(`assumed: ${each.stream}: ${taken}`),
        -index,
      ]),
    );
  const telling = [
    { facts: inOrder(new Map(parked)), percent: SHARE_PERCENT.parked },
    { facts: inOrder(new Map([...gates, ...flaky])), percent: SHARE_PERCENT.gates },
    { facts: inOrder(new Map(reviews)), percent: SHARE_PERCENT.reviews },
    { facts: rescued.sort(), percent: SHARE_PERCENT.rescued },
    { facts: inOrder(longIn(histories, since)), percent: SHARE_PERCENT.long },
    { facts: inOrder(new Map(repeated)), percent: SHARE_PERCENT.repeated },
  ];
  const kinds = [
    ...telling,
    { facts: inOrder(ownIn(histories, since)), percent: SHARE_PERCENT.own },
    { facts: numbersOf(histories, since), percent: SHARE_PERCENT.numbers },
    { facts: inOrder(new Map(assumed)).slice(0, MAX_ASSUMED), percent: SHARE_PERCENT.assumed },
  ];
  const all = kinds.reduce((count, kind) => count + kind.facts.length, 0);
  const heading = `What boros measured in the work of the project ${project} in the last ${EVIDENCE_DAYS} days, one fact a line:`;
  const facts = fitted(kinds, MAX_EVIDENCE_CHARS - heading.length - leftOut(all).length - 1).flat();
  const more = facts.length === all ? [] : [leftOut(all - facts.length)];
  return {
    facts,
    signals: telling.reduce((count, kind) => count + kind.facts.length, 0),
    text: [heading, ...facts.map((each) => `${FACT_MARK}${each}`), ...more].join("\n"),
  };
}
