import {
  ABSENT,
  AssumptionsSchema,
  addUsage,
  CommitIdSchema,
  evolve,
  type Instant,
  InstantSchema,
  NO_USAGE,
  ParkReasonSchema,
  RunUsageSchema,
  StreamIdSchema,
  type StreamState,
  TierSchema,
} from "@boros/kernel";
import { z } from "zod";
import { changedNothing, ownOpening, refusalsNotRepeated, restingOn, stateOf } from "./history.ts";
import { type Look, LooksCountSchema, looksCounted, NO_LOOKS } from "./look.ts";
import type { StoredEvent } from "./ports.ts";

const count = z.number().int().nonnegative();
const stream = StreamIdSchema;
const intent = z.string().optional();

/**
 * What the trunk read after an entry: its checks passed it, refused it each time they were asked
 * (with the gate and the detail of the last refusal), or it is unread. Unread is neither green nor
 * red: the trunk was not read yet, the question failed, the project has no checks to read it with,
 * or it was refused once and is asked again.
 */
const TrunkAfterSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("green") }),
  z.object({ kind: z.literal("red"), gate: z.string(), detail: z.string() }),
  z.object({ kind: z.literal("unread") }),
]);
type TrunkAfter = z.infer<typeof TrunkAfterSchema>;

/** What an entry says of a trunk that nothing was read of, and what a summary written before the trunk was read says. */
const UNREAD = { kind: "unread" } as const;

/**
 * What boros did over a window of time, for a person to read from top to bottom. It is read from
 * the events that happened inside the window, but for what the trunk read after an entry, and
 * every list is in time order.
 */
export const WorkSummarySchema = z.object({
  window: z.object({ since: InstantSchema, until: InstantSchema }),
  /**
   * The streams that reached the trunk inside the window, and at which commit. `changedNothing` is
   * on the ones whose change changes no file: the request already held, and nothing was changed.
   * `trunk` is what the trunk read after the entry, whenever it was read, inside the window or not.
   */
  merged: z.array(
    z.object({
      stream,
      intent,
      commit: CommitIdSchema,
      changedNothing: z.literal(true).optional(),
      trunk: TrunkAfterSchema.default(UNREAD),
      at: InstantSchema,
    }),
  ),
  /** The streams that are parked now and stopped inside the window, but for the ones of the next list. */
  stopped: z.array(
    z.object({ stream, intent, reason: ParkReasonSchema, detail: z.string(), at: InstantSchema }),
  ),
  /**
   * The streams that ended inside the window with a change above what their request lets into the
   * trunk by itself, and are parked so now: the commit that each one keeps, and its tier. Nothing
   * waits for them. Whoever answers for the work lets one in afterwards, or leaves it.
   */
  aboveAutonomy: z.array(
    z.object({
      stream,
      intent,
      head: CommitIdSchema.optional(),
      tier: TierSchema.optional(),
      detail: z.string(),
      at: InstantSchema,
    }),
  ),
  /** What each planner took for granted, word for word, in the plans written inside the window. */
  assumptions: z.array(z.object({ stream, intent, assumptions: AssumptionsSchema, at: InstantSchema })),
  /** The checks that refused work once and passed when asked again on the same work, by name. */
  checksThatChangedTheirMind: z.array(z.object({ gate: z.string(), times: count, streams: z.array(stream) })),
  /**
   * The streams that boros opened for itself inside the window: the facts each one rests on, word
   * for word, and where it is now, with the reason when it is parked.
   */
  proposed: z
    .array(
      z.object({
        stream,
        intent,
        evidence: z.array(z.string()),
        status: z.string(),
        reason: ParkReasonSchema.optional(),
        at: InstantSchema,
      }),
    )
    .default([]),
  /**
   * The looks at the project that boros took by itself inside the window, how many asked for work
   * and what they consumed. A summary written before looks were counted has none.
   */
  looks: LooksCountSchema.default(NO_LOOKS),
  /** What the window consumed: the sessions that ended inside it, and each look as one session more. */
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

/**
 * What the trunk read after the stream entered it, from the whole history: the reading belongs to
 * the entry, and may come after the window that holds it. A trunk refused once is asked again, and
 * stays unread until it is answered.
 */
function trunkAfter(history: readonly StoredEvent[]): TrunkAfter {
  const read = history.findLast(
    ({ body }) => body.type === "TrunkPassed" || body.type === "TrunkFailed",
  )?.body;
  if (read?.type === "TrunkFailed") return { kind: "red", gate: read.gate, detail: read.detail };
  return read?.type === "TrunkPassed" ? { kind: "green" } : UNREAD;
}

function mergedIn(history: readonly StoredEvent[], inWindow: Window): WorkSummary["merged"] {
  const intent = intentOf(history);
  // A stream merges once and only the trunk is read after it, so its last assessment is of the merged change.
  const nothing = changedNothing(history) ? { changedNothing: true as const } : {};
  const trunk = trunkAfter(history);
  return history.filter(inWindow).flatMap((event) =>
    event.body.type === "StreamMerged"
      ? [
          {
            stream: event.meta.stream,
            intent,
            commit: event.body.commit,
            ...nothing,
            trunk,
            at: event.meta.occurredAt,
          },
        ]
      : [],
  );
}

/**
 * What was taken for granted each time the stream was planned: at first, and when what was left of
 * it was planned again. The events of a plan are the ones that carry assumptions.
 */
function assumedIn(history: readonly StoredEvent[], inWindow: Window): WorkSummary["assumptions"] {
  const intent = intentOf(history);
  return history
    .filter(inWindow)
    .flatMap(({ body, meta }) =>
      "assumptions" in body && body.assumptions && body.assumptions.length > 0
        ? [{ stream: meta.stream, intent, assumptions: body.assumptions, at: meta.occurredAt }]
        : [],
    );
}

/**
 * The event that parked the stream the last time it stopped. A parked stream that is cancelled
 * stopped before, when it was parked: the cancel does not stop it again.
 */
function parkingOf(history: readonly StoredEvent[]): StoredEvent | undefined {
  let state: StreamState = ABSENT;
  let parking: StoredEvent | undefined;
  for (const event of history) {
    if (event.body.type === "StreamParked" && state.status !== "parked") parking = event;
    state = evolve(state, event.body);
  }
  return parking;
}

/**
 * A stream that is parked now and stopped inside the window: among the stopped, or apart when its
 * change is above what its request lets into the trunk. Such a stream is over like any other parked
 * one, so it is told in the window it ended in and not again: a summary reminds nobody of it.
 */
function parkedNow(history: readonly StoredEvent[], inWindow: Window) {
  const state = stateOf(history);
  const parked = parkingOf(history);
  if (state.status !== "parked" || parked === undefined || !inWindow(parked)) return {};
  const { stream: id, occurredAt: at } = parked.meta;
  const intent = intentOf(history);
  if (state.reason !== "needs_authorization") {
    return { stopped: { stream: id, intent, reason: state.reason, detail: state.detail, at } };
  }
  // Where the stream stopped no longer says the tier of its change: the last time the change was
  // assessed does, and the commit that was assessed is the one that the stream keeps.
  const assessed = history.findLast((event) => event.body.type === "ChangeAssessed")?.body;
  const change = assessed?.type === "ChangeAssessed" ? { head: assessed.head, tier: assessed.tier } : {};
  return { aboveAutonomy: { stream: id, intent, ...change, detail: state.detail, at } };
}

/** A stream that boros opened for itself inside the window, with what it rests on and what became of it. */
function proposedIn(history: readonly StoredEvent[], inWindow: Window): WorkSummary["proposed"] {
  const opened = ownOpening(history);
  if (opened === undefined || !inWindow(opened)) return [];
  const state = stateOf(history);
  const reason = state.status === "parked" ? { reason: state.reason } : {};
  const { stream: id, occurredAt: at } = opened.meta;
  const evidence = [...restingOn(opened)];
  return [{ stream: id, intent: intentOf(history), evidence, status: state.status, ...reason, at }];
}

type Changed = Map<string, { times: number; streams: Set<Group>; first: number }>;

function changedMinds(histories: readonly (readonly StoredEvent[])[], inWindow: Window) {
  const changed: Changed = new Map();
  for (const history of histories) {
    for (const { body, meta } of refusalsNotRepeated(history).filter(inWindow)) {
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

/** The looks of a summary that is given none. */
const NO_LOOK: readonly Look[] = [];

/**
 * The summary of the events that happened from `since` to `until`, and of the looks recorded then,
 * both ends included. Each history is the events of one stream, in order.
 */
export function summaryOf(
  histories: readonly (readonly StoredEvent[])[],
  since: Instant,
  until: Instant,
  recorded = NO_LOOK,
): WorkSummary {
  const inWindow: Window = ({ meta }) => meta.occurredAt >= since && meta.occurredAt <= until;
  const parked = histories.map((history) => parkedNow(history, inWindow));
  const looks = looksCounted(recorded, ({ recordedAt }) => recordedAt >= since && recordedAt <= until);
  const consumed = [
    ...histories.map((history) => consumedIn(history, inWindow)),
    { usage: looks.usage, sessions: looks.runs },
  ];
  return {
    window: { since, until },
    merged: histories.flatMap((history) => mergedIn(history, inWindow)).sort(byTime),
    stopped: parked.flatMap(({ stopped }) => stopped ?? []).sort(byTime),
    aboveAutonomy: parked.flatMap(({ aboveAutonomy }) => aboveAutonomy ?? []).sort(byTime),
    assumptions: histories.flatMap((history) => assumedIn(history, inWindow)).sort(byTime),
    proposed: histories.flatMap((history) => proposedIn(history, inWindow)).sort(byTime),
    checksThatChangedTheirMind: changedMinds(histories, inWindow),
    looks,
    consumed: {
      usage: consumed.reduce((total, each) => addUsage(total, each.usage), NO_USAGE),
      sessions: consumed.reduce((total, each) => total + each.sessions, 0),
    },
  };
}
