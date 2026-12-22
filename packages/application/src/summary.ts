import {
  AssumptionsSchema,
  addUsage,
  CommitIdSchema,
  type Instant,
  InstantSchema,
  NO_USAGE,
  ParkReasonSchema,
  RunUsageSchema,
  StreamIdSchema,
  TierSchema,
} from "@boros/kernel";
import { z } from "zod";
import { stateOf } from "./history.ts";
import type { StoredEvent } from "./ports.ts";

const count = z.number().int().nonnegative();
const stream = StreamIdSchema;
const intent = z.string().optional();

/**
 * What boros did over a window of time, for a person to read from top to bottom. It is read from
 * the events that happened inside the window and nothing else, and every list is in time order.
 */
export const WorkSummarySchema = z.object({
  window: z.object({ since: InstantSchema, until: InstantSchema }),
  /** The streams that reached the trunk inside the window, and at which commit. */
  merged: z.array(z.object({ stream, intent, commit: CommitIdSchema, at: InstantSchema })),
  /** The streams that are parked now for a reason other than needing authorization, and stopped inside the window. */
  stopped: z.array(
    z.object({ stream, intent, reason: ParkReasonSchema, detail: z.string(), at: InstantSchema }),
  ),
  /** The changes that wait for someone to let them in, however long ago they parked. */
  waiting: z.array(
    z.object({
      stream,
      intent,
      head: CommitIdSchema.optional(),
      tier: TierSchema.optional(),
      detail: z.string(),
      since: InstantSchema,
    }),
  ),
  /** What each planner took for granted, word for word, in the plans written inside the window. */
  assumptions: z.array(z.object({ stream, intent, assumptions: AssumptionsSchema, at: InstantSchema })),
  /** The checks that refused work once and passed when asked again on the same work, by name. */
  checksThatChangedTheirMind: z.array(z.object({ gate: z.string(), times: count, streams: z.array(stream) })),
  /** What the sessions that ended inside the window consumed. */
  consumed: z.object({ usage: RunUsageSchema, sessions: count }),
});
export type WorkSummary = z.infer<typeof WorkSummarySchema>;

const byTime = (a: { readonly at: number }, b: { readonly at: number }) => a.at - b.at;

/** What the request said, from the first event of the stream. */
function intentOf(history: readonly StoredEvent[]): string | undefined {
  const first = history[0]?.body;
  return first?.type === "StreamOpened" || first?.type === "StreamPlanned" ? first.intent : undefined;
}

type Window = (event: StoredEvent) => boolean;
type Group = z.infer<typeof stream>;

/** The events of a stream that carry what a session consumed, inside the window. */
function consumedIn(history: readonly StoredEvent[], inWindow: Window): WorkSummary["consumed"] {
  let usage = NO_USAGE;
  let sessions = 0;
  for (const { body } of history.filter(inWindow)) {
    if (!("usage" in body) || !body.usage) continue;
    usage = addUsage(usage, body.usage);
    sessions += 1;
  }
  return { usage, sessions };
}

function mergedIn(history: readonly StoredEvent[], inWindow: Window): WorkSummary["merged"] {
  const intent = intentOf(history);
  return history
    .filter(inWindow)
    .flatMap((event) =>
      event.body.type === "StreamMerged"
        ? [{ stream: event.meta.stream, intent, commit: event.body.commit, at: event.meta.occurredAt }]
        : [],
    );
}

function assumedIn(history: readonly StoredEvent[], inWindow: Window): WorkSummary["assumptions"] {
  const intent = intentOf(history);
  return history
    .filter(inWindow)
    .flatMap(({ body, meta }) =>
      body.type === "StreamPlanned" && body.assumptions && body.assumptions.length > 0
        ? [{ stream: meta.stream, intent, assumptions: body.assumptions, at: meta.occurredAt }]
        : [],
    );
}

/** The streams that are parked now: stopped when the reason is not authorization, waiting when it is. */
function parkedNow(history: readonly StoredEvent[], inWindow: Window) {
  const state = stateOf(history);
  const parked = history.findLast((event) => event.body.type === "StreamParked");
  if (state.status !== "parked" || parked === undefined) return {};
  const { stream: id, occurredAt: at } = parked.meta;
  const intent = intentOf(history);
  if (state.reason !== "needs_authorization") {
    return inWindow(parked)
      ? { stopped: { stream: id, intent, reason: state.reason, detail: state.detail, at } }
      : {};
  }
  const holder = state.at;
  const waiting = {
    stream: id,
    intent,
    ...("head" in holder ? { head: holder.head } : {}),
    ...("tier" in holder ? { tier: holder.tier } : {}),
    detail: state.detail,
    since: at,
  };
  return { waiting };
}

/**
 * The refusals that were asked again and then passed on the same work. The policy allows more than
 * one rerun, so every refusal of the unbroken run that ends in a pass counts, not only the last.
 */
function refusedThenPassed(history: readonly StoredEvent[]): StoredEvent[] {
  const found: StoredEvent[] = [];
  let pending: StoredEvent[] = [];
  for (const event of history.filter(({ body }) => body.type.startsWith("Gates"))) {
    if (event.body.type === "GatesAskedAgain") pending.push(event);
    else {
      if (event.body.type === "GatesPassed") found.push(...pending);
      pending = [];
    }
  }
  return found;
}

type Changed = Map<string, { times: number; streams: Set<Group>; first: number }>;

function changedMinds(histories: readonly (readonly StoredEvent[])[], inWindow: Window) {
  const changed: Changed = new Map();
  for (const history of histories) {
    for (const { body, meta } of refusedThenPassed(history).filter(inWindow)) {
      if (body.type !== "GatesAskedAgain") continue;
      const entry = changed.get(body.gate) ?? { times: 0, streams: new Set(), first: meta.occurredAt };
      entry.times += 1;
      entry.streams.add(meta.stream);
      changed.set(body.gate, entry);
    }
  }
  return [...changed.entries()]
    .sort(([, a], [, b]) => a.first - b.first)
    .map(([gate, entry]) => ({ gate, times: entry.times, streams: [...entry.streams] }));
}

/**
 * The summary of the events that happened from `since` to `until`, both included. Each history is
 * the events of one stream, in order.
 */
export function summaryOf(
  histories: readonly (readonly StoredEvent[])[],
  since: Instant,
  until: Instant,
): WorkSummary {
  const inWindow: Window = ({ meta }) => meta.occurredAt >= since && meta.occurredAt <= until;
  const parked = histories.map((history) => parkedNow(history, inWindow));
  const consumed = histories.map((history) => consumedIn(history, inWindow));
  return {
    window: { since, until },
    merged: histories.flatMap((history) => mergedIn(history, inWindow)).sort(byTime),
    stopped: parked.flatMap(({ stopped }) => stopped ?? []).sort(byTime),
    waiting: parked.flatMap(({ waiting }) => waiting ?? []).sort((a, b) => a.since - b.since),
    assumptions: histories.flatMap((history) => assumedIn(history, inWindow)).sort(byTime),
    checksThatChangedTheirMind: changedMinds(histories, inWindow),
    consumed: {
      usage: consumed.reduce((total, each) => addUsage(total, each.usage), NO_USAGE),
      sessions: consumed.reduce((total, each) => total + each.sessions, 0),
    },
  };
}
