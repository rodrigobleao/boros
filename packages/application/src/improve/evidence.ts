import {
  describeStepFailure,
  type Instant,
  InstantSchema,
  MS_PER_DAY,
  MS_PER_MINUTE,
  type ParkReason,
  type ProjectId,
  saidWithoutNewPlan,
} from "@boros/kernel";
import { foldChangesOfNameIntoParks, ownOpening, partOpenedBy } from "../log/history.ts";
import type { StoredEvent } from "../ports.ts";
import { reportOf } from "../reports/report.ts";
import { summaryOf } from "../reports/summary.ts";
import { countWithNoun } from "../shared/text.ts";
import { writeFact } from "./evidence-fact.ts";
import { climbedIn, whereIs } from "./evidence-ladder.ts";
import { longIn } from "./evidence-long.ts";
import { FACT_MARK, fitted, SHARE_PERCENT, said } from "./evidence-room.ts";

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

/** What a planner took for granted is a lead and no more: a few of them are enough. */
const MAX_ASSUMED = 6;

const TAKEN_FOR_GRANTED = "its planner took this for granted";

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

/** A run that ended without its work, and the words it said. */
type FailedRun = { readonly run: Seen; readonly why: string };

/**
 * The runs that a park tells: those that said its words, alone or as the kernel writes them after a
 * planning that gave no plan, which cuts the end of long ones.
 */
function toldBy(detail: string, runs: readonly FailedRun[]): Seen[] {
  return runs.filter(({ why }) => detail === why || detail === saidWithoutNewPlan(why)).map(({ run }) => run);
}

function runsToldByPark(park: { reason: ParkReason; detail: string }, runs: readonly FailedRun[]): Seen[] {
  if (park.reason !== "runs_without_turn") return toldBy(park.detail, runs);
  const lastWords = runs.at(-1)?.why;
  return runs.filter(({ why }) => why === lastWords).map(({ run }) => run);
}

/**
 * What the events of the window tell, each under the name of what caused it: a gate, a file, a
 * reason. A run that was repeated is no fact by itself: it is told with the gate that refused its
 * work or the file a review found a problem in, and counted over all streams when it names neither.
 * A run that ended without its work and after which its stream was parked is told by the park when
 * the park says the same words, alone or after what a planning that gave no plan said: told again,
 * one cause would look like two. A run that said other words is another cause, and is still told.
 */
function seenIn(events: History, climbed: ReadonlyMap<string, string>) {
  const parked: Seen[] = [];
  const refused: Seen[] = [];
  const found: Seen[] = [];
  const repeated: Seen[] = [];
  // The runs of each stream that ended without their work so far, with their words, and those that a park after them told.
  const failedRuns = new Map<string, FailedRun[]>();
  const toldByPark: Seen[] = [];
  const runsLadderEndedOn = new Map<string, readonly Seen[]>();
  for (const { body, meta } of events) {
    const { stream, occurredAt: at } = meta;
    const seen = (what: string, words = ""): Seen => ({ what, stream, said: words, at });
    const runs = failedRuns.get(stream) ?? [];
    switch (body.type) {
      case "StreamParked":
        // A change that ended above what its request lets into the trunk went as it was asked: nothing went wrong.
        if (body.reason === "needs_authorization") break;
        parked.push(seen(`${stream}, ${body.reason}`, body.detail));
        toldByPark.push(...runsToldByPark(body, runs));
        break;
      case "AnalystAskedAtLadderEnd":
        runsLadderEndedOn.set(stream, toldBy(describeStepFailure(body.feedback), runs));
        break;
      case "AnalystSaidStopAtLadderEnd":
        toldByPark.push(...(runsLadderEndedOn.get(stream) ?? []));
        break;
      case "GatesFailed":
        refused.push(seen(body.gate, body.detail));
        break;
      case "RunFailed":
      case "RunWithoutTurn":
      case "RunOutOfReach":
      case "RunPastLimit": {
        const run = seen(`a run ended without its work: ${said(body.why)}`);
        repeated.push(run);
        failedRuns.set(stream, [...runs, { run, why: body.why }]);
        break;
      }
      case "ReviewRejected":
        found.push(...body.findings.map((finding) => seen(finding.path, finding.problem)));
        break;
      case "StepRetryGranted":
        if (body.feedback.kind === "conflict") repeated.push(seen(CLASH));
        break;
      default:
    }
  }
  // The streams in which something went wrong after their plan: what their planners took for granted is a lead.
  const troubled = new Set([...[...parked, ...found].map((each) => each.stream), ...climbed.keys()]);
  const again = repeated.filter((each) => !toldByPark.includes(each));
  return { parked, refused, found, repeated: again, troubled };
}

function addOriginalsOfTroubledParts(
  troubled: ReadonlySet<string>,
  histories: readonly History[],
): ReadonlySet<string> {
  const originals = histories.flat().flatMap((event) => {
    const part = partOpenedBy(event);
    return part !== undefined && troubled.has(event.meta.stream) ? [part.original] : [];
  });
  return new Set([...troubled, ...originals]);
}

/** The facts of the things that were counted, ranked by how many times each happened. */
function byTimes(kind: string, seen: readonly Seen[], told: (each: Counted) => string): [string, number][] {
  return counted(seen).map((each) => [writeFact(`${kind}: ${each.what}`, told(each)), each.times]);
}

/** The streams that boros opened for itself in the window, the newest first, and where each one is now. */
function ownIn(histories: readonly History[], since: Instant): Ranked {
  return new Map(
    histories.flatMap((history): [string, number][] => {
      const opened = ownOpening(history);
      if (opened === undefined || opened.meta.occurredAt < since) return [];
      const told = `boros asked for it by itself, and it is ${whereIs(history)}`;
      return [[writeFact(`own: ${opened.meta.stream}`, told), opened.meta.occurredAt]];
    }),
  );
}

/** How the work went as a whole, in the numbers that the report already counts. */
function numbersOf(histories: readonly History[], since: Instant): string[] {
  const report = reportOf(histories, since);
  const { sessionsPerMerged: sessions, msToMerge } = report;
  const tookToTheTrunk = [
    ...(sessions === undefined ? [] : [countWithNoun(sessions, "session")]),
    ...(msToMerge === undefined ? [] : [countWithNoun(Math.round(msToMerge / MS_PER_MINUTE), "minute")]),
  ];
  const median: [string, string][] =
    tookToTheTrunk.length === 0
      ? []
      : [["time to the trunk", `a stream took ${tookToTheTrunk.join(" and ")}, at the median`]];
  const lines: [string, string][] = [
    [
      "streams",
      `${countWithNoun(report.streams, "stream")}, ${report.merged} in the trunk, ${report.open} under way`,
    ],
    ...median,
    [
      "steps",
      `${countWithNoun(report.steps, "step")} committed, ${report.stepsAtFirstRun} at their first run`,
    ],
    [
      "readings",
      `${countWithNoun(report.reviewed, "change")} read, ${report.approvedAtFirstReading} approved at the first reading`,
    ],
  ];
  return lines.map(([which, told]) => writeFact(`numbers: ${which}`, told));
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
 * ones whose change ended above what their request lets into the trunk, the gates that refused
 * work, by name, what reviews found, by file, how far each stream climbed the ladder and how it
 * ended, the streams that took the most sessions, the work that was done again for a reason that
 * names no gate and no file, what boros asked for itself, the numbers of the report, and last what
 * planners took for granted in streams where something then went wrong or that climbed the ladder.
 * Each kind has its share of the room. The same events on the same day give the same text: the
 * facts of a kind are ranked and then sorted, and nothing says when the text was made. Each
 * history is the events of one stream, in order.
 */
export function evidenceOf(project: ProjectId, histories: readonly History[], now: Instant): Evidence {
  const since = windowBefore(now);
  const summary = summaryOf(histories, since, now);
  const inTime = (one: StoredEvent, other: StoredEvent) => one.meta.occurredAt - other.meta.occurredAt;
  const climbed = climbedIn(histories, since);
  const seen = seenIn(
    histories
      .flatMap(foldChangesOfNameIntoParks)
      .filter(({ meta }) => meta.occurredAt >= since)
      .sort(inTime),
    climbed,
  );
  const parked = counted(seen.parked).map((each): [string, number] => [
    writeFact(
      `parked: ${each.what}`,
      `${countWithNoun(each.times, "time")}. The last time: ${said(each.said)}`,
    ),
    each.at,
  ]);
  const gates = byTimes(
    "gate",
    seen.refused,
    (each) =>
      `refused work ${countWithNoun(each.times, "time")} in ${countWithNoun(each.streams.size, "stream")}. The last time: ${said(each.said)}`,
  );
  const flaky = summary.checksThatChangedTheirMind.map((each): [string, number] => [
    writeFact(
      `flaky: ${each.gate}`,
      `refused work ${countWithNoun(each.times, "time")} in ${countWithNoun(each.streams.length, "stream")}, and passed when asked again on the same work`,
    ),
    each.times,
  ]);
  const reviews = byTimes(
    "review",
    seen.found,
    (each) =>
      `${countWithNoun(each.times, "finding")} in ${countWithNoun(each.streams.size, "stream")}. The last one: ${said(each.said)}`,
  );
  const repeated = byTimes(
    "again",
    seen.repeated,
    (each) => `${countWithNoun(each.times, "time")} in ${countWithNoun(each.streams.size, "stream")}`,
  );
  const troubled = addOriginalsOfTroubledParts(seen.troubled, histories);
  // The first thing that each planner took for granted comes before the second of any: a few lines tell of several streams.
  const assumed = summary.assumptions
    .filter((each) => troubled.has(each.stream))
    .flatMap((each) =>
      each.assumptions.map((taken, index): [string, number] => [
        writeFact(`assumed: ${each.stream}: ${taken}`, TAKEN_FOR_GRANTED),
        -index,
      ]),
    );
  const telling = [
    { facts: inOrder(new Map(parked)), percent: SHARE_PERCENT.parked },
    { facts: inOrder(new Map([...gates, ...flaky])), percent: SHARE_PERCENT.gates },
    { facts: inOrder(new Map(reviews)), percent: SHARE_PERCENT.reviews },
    { facts: [...climbed.values()].sort(), percent: SHARE_PERCENT.rescued },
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
