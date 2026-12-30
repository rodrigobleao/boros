import { type Instant, MS_PER_MINUTE } from "@boros/kernel";
import { eventsUpToEntryIntoTrunk, leaveOutEventsBesideWork } from "../log/events-left-out.ts";
import { sessionsOf, stateOf, usageOf } from "../log/history.ts";
import type { StoredEvent } from "../ports.ts";
import { countWithNoun } from "../shared/text.ts";
import { writeFact } from "./evidence-fact.ts";

/** The streams that took more sessions than their steps ask for, as one kind of the facts of what boros measured tells them. */

type History = readonly StoredEvent[];

/** The facts of the kind, each with what ranks it among them: the greater comes first. */
type Ranked = ReadonlyMap<string, number>;

/** A stream that goes well has a run for each step, and besides them one planning and one reading. */
const SESSIONS_BESIDE_THE_STEPS = 2;

/**
 * The share of the time of a stream, from its first event to its last, above which its wait is said
 * apart: when most of that time went in the queue behind other work, its work alone would hide it.
 */
const WAIT_SAID_ABOVE_SHARE = 0.5;

/**
 * The events that end a round of gates, or the part of it that runs on this machine: the time since
 * the event before is the time the gates took.
 */
const GATE_ENDINGS: ReadonlySet<string> = new Set([
  "ChecksAwaited",
  "GatesPassed",
  "GatesFailed",
  "GatesAskedAgain",
  "GatesCouldNotRun",
]);

/**
 * How long a stream was at work: the time its sessions took, as their usage says, and the time its
 * gates took, which no event records, from the event before each round's ending to that ending.
 */
function timeSpentWorking(history: History, first: number): number {
  let work = usageOf(history).durationMs;
  let before = first;
  for (const { body, meta } of leaveOutEventsBesideWork(history)) {
    if (GATE_ENDINGS.has(body.type)) work += meta.occurredAt - before;
    before = meta.occurredAt;
  }
  return work;
}

/**
 * The streams of the window that took more sessions than their steps ask for when all goes well,
 * the ones that took the most first: each of those sessions is a run, a planning or a reading that
 * had to be done again. The minutes are those of its work, and its wait is said apart when it was
 * most of the time from when the stream was asked to when it was last heard of, and a minute or more.
 */
export function longIn(histories: readonly History[], since: Instant): Ranked {
  return new Map(
    histories.flatMap((history): [string, number][] => {
      const [opening] = history;
      if (opening === undefined) return [];
      const { stream } = opening.meta;
      const instants = eventsUpToEntryIntoTrunk(history).map((event) => event.meta.occurredAt);
      const planned = history.findLast(({ body }) => body.type === "StreamPlanned")?.body;
      const steps = planned?.type === "StreamPlanned" ? planned.plan.length : 0;
      const sessions = sessionsOf(history);
      const first = Math.min(...instants);
      if (first < since || sessions <= steps + SESSIONS_BESIDE_THE_STEPS) return [];
      const span = Math.max(...instants) - first;
      const work = timeSpentWorking(history, first);
      const wait = span - work;
      const waitMinutes = Math.round(wait / MS_PER_MINUTE);
      // A wait that rounds to no minute is no wait that a person would notice, whatever its share.
      const waited =
        wait > span * WAIT_SAID_ABOVE_SHARE && waitMinutes > 0
          ? ` after a wait of ${countWithNoun(waitMinutes, "minute")}`
          : "";
      const minutes = countWithNoun(Math.round(work / MS_PER_MINUTE), "minute");
      const told = `took ${sessions} sessions and ${minutes} for ${countWithNoun(steps, "step")}${waited}, and is ${stateOf(history).status}`;
      return [[writeFact(`long: ${stream}`, told), sessions]];
    }),
  );
}
