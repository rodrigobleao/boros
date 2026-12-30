import {
  cutIntentToShow,
  IntentShownSchema,
  labelOf,
  leaveOutEventsBesideWork,
  openedAs,
  placesOf,
  type StoredEvent,
  type StreamReading,
} from "@boros/application";
import {
  ActorSchema,
  AssumptionsSchema,
  CommitIdSchema,
  InstantSchema,
  NamesOfPartsSchema,
  ParkReasonSchema,
  PartOfRequestSchema,
  PlaceSchema,
  RuntimeNameSchema,
  RunUsageSchema,
  StreamIdSchema,
  type StreamState,
  TierSchema,
} from "@boros/kernel";
import { z } from "zod";

/**
 * A stream as a client sees it: where it is, what it waits for, how it ended and what it consumed.
 * It is derived from the events of the stream each time, so it never says anything the log does not.
 */
export const StreamViewSchema = z.object({
  id: StreamIdSchema,
  /** A line that names the stream in a list: the first line of what was asked. */
  title: z.string(),
  /** Who asked for its work: a person, by the name of their token or of the place where they asked, or the system, which is boros itself. */
  askedBy: ActorSchema.optional(),
  status: z
    .string()
    .describe(
      "Where the stream is: queued, planning, ready, running, verifying, diagnosing, replanning, analyzing, sealing, checking, assessing, reviewing, integrating, reverifying, proving, stopping, merged, divided, parked. While it is checking, it waits for the checks at the remote of its whole change, or for a trunk that one of them refuses by itself, as the summary says. While it is proving, it waits for its last gates before the trunk. Once it is divided it is over, which is no failure: the steps of its plan go on, in order, in other streams, each with one step or more, and it has neither `commit` nor `reason`, but `parts`, the names of those streams. boros may come to say others: a client shows one it does not know as it is, and tells the end of a stream by `commit`, `reason` or `parts`.",
    ),
  intent: IntentShownSchema.optional(),
  /** Up to which tier the request lets its change into the trunk by itself, when a person named one: the policy says it when it is missing. */
  autonomy: TierSchema.optional(),
  /** The step the stream is at, counted from one, of how many, and the attempt at it. */
  step: z.number().int().positive().optional(),
  steps: z.number().int().positive().optional(),
  attempt: z.number().int().positive().optional(),
  /** The risk tier of its change, once the change is under review. */
  tier: TierSchema.optional(),
  /** The runtime the stream waits for, when that runtime could not take the work. */
  waitingFor: z.object({ runtime: RuntimeNameSchema, until: InstantSchema, why: z.string() }).optional(),
  /** Why the stream stopped without reaching the trunk, when it did. */
  reason: ParkReasonSchema.optional(),
  detail: z.string().optional(),
  /**
   * Who gave the latest order to stop the stream, while it stops and once it is parked for it: a
   * person, by the name of their token or of the place where they asked, a service, or the system,
   * which is boros itself.
   */
  cancelledBy: ActorSchema.optional(),
  /** Where a parked stream was when it stopped, which is where it goes on from if it is taken up again. */
  stoppedAt: z.string().optional(),
  /** The commit of the stream that its change is judged by: the one under review, or the one that a parked stream keeps. */
  head: CommitIdSchema.optional(),
  /** The commit of the trunk that holds the work, once it is there. */
  commit: CommitIdSchema.optional(),
  parts: NamesOfPartsSchema.describe(
    "The streams that carry out the steps of its plan, in order, each with one step or more. Only a divided stream has it.",
  ).optional(),
  part: PartOfRequestSchema.describe(
    "Which part of a request the stream carries out: the stream that was divided, the number of this part, counted from one, and how many there are. Only a part has it.",
  ).optional(),
  /** What boros took for granted when it planned the stream. */
  assumptions: AssumptionsSchema.optional(),
  /**
   * Where the record of its change is seen, where the project is read: its pull request, by the
   * address of its page as the forge gave it and its number there. Missing until one was opened.
   */
  record: PlaceSchema.optional(),
  /** Where its work was asked, when that was a place outside boros: its issue, by the same two. */
  askedIn: PlaceSchema.optional(),
  /** How many sessions of an agent it had: plannings, runs and reviews. */
  sessions: z.number().int().nonnegative(),
  usage: RunUsageSchema,
  createdAt: InstantSchema,
  updatedAt: InstantSchema,
});
export type StreamView = z.infer<typeof StreamViewSchema>;

type Part = Partial<StreamView>;

function progressOf(state: StreamState): Part {
  if (!("plan" in state) || !("step" in state)) return {};
  return { step: state.step + 1, steps: state.plan.length, attempt: state.attempt };
}

function runtimeWaitedForBy(state: StreamState): Part {
  if (!("hold" in state) || !state.hold) return {};
  const { runtime, until, why } = state.hold;
  return { waitingFor: { runtime, until, why } };
}

/** The commit that the change of a stream is judged by, once its last step is committed. */
function headOf(state: StreamState): Part {
  const holder = state.status === "parked" ? state.at : state;
  return "head" in holder ? { head: holder.head } : {};
}

function endOf(state: StreamState): Part {
  if (state.status === "merged") return { commit: state.commit };
  if (state.status === "parked") {
    return { reason: state.reason, detail: state.detail, stoppedAt: state.at.status };
  }
  return state.status === "reviewing" ? { tier: state.tier } : {};
}

function placeInDividedRequest(state: StreamState): Part {
  return {
    ...(state.status === "divided" ? { parts: state.parts } : {}),
    ...(state.part === undefined ? {} : { part: state.part }),
  };
}

/**
 * What comes right before the parking that ends work a cancel stopped. That parking follows the last
 * word of the work, not an order, and boros records it as its own: the order is the stop before it.
 */
const END_OF_STOPPED_WORK: ReadonlySet<string | undefined> = new Set(["StreamStopping", "WorkStopped"]);

/**
 * Whether the event at this place in the log is one that an order to stop the stream left. Its reason
 * is not asked: a stream parked for a cancel was parked last by it, and an order to stop came after
 * every parking before it.
 */
function cancelledAt(history: readonly StoredEvent[], index: number): boolean {
  const type = history[index]?.body.type;
  if (type === "StreamStopping") return true;
  return type === "StreamParked" && !END_OF_STOPPED_WORK.has(history[index - 1]?.body.type);
}

/** Who stopped the stream, while it is stopping or parked because it was cancelled. */
function cancelOf(state: StreamState, history: readonly StoredEvent[]): Part {
  const cancelled =
    state.status === "stopping" || (state.status === "parked" && state.reason === "cancelled");
  if (!cancelled) return {};
  const told = leaveOutEventsBesideWork(history);
  const order = told.findLast((_, index) => cancelledAt(told, index));
  return order === undefined ? {} : { cancelledBy: order.meta.actor };
}

/** What the request said, and what boros took for granted when it planned it. */
function askedOf(history: readonly StoredEvent[]): Part {
  const first = history[0]?.body;
  const intent = first?.type === "StreamOpened" || first?.type === "StreamPlanned" ? first.intent : undefined;
  const planned = history.findLast((event) => event.body.type === "StreamPlanned")?.body;
  const assumptions = planned?.type === "StreamPlanned" ? planned.assumptions : undefined;
  // boros never says how far its own change may go, so a tier in the log of its own work holds it to nothing.
  const { own, autonomy } = openedAs(history);
  return {
    ...(intent === undefined ? {} : { intent: cutIntentToShow(intent) }),
    ...(own || autonomy === undefined ? {} : { autonomy }),
    ...(assumptions === undefined || assumptions.length === 0 ? {} : { assumptions }),
  };
}

/** The view of a stream, from what its events tell. */
export function viewOf(reading: StreamReading): StreamView {
  const { id, history, state, sessions, usage, createdAt, updatedAt } = reading;
  return {
    id,
    ...labelOf(reading),
    status: state.status,
    ...askedOf(history),
    ...progressOf(state),
    ...runtimeWaitedForBy(state),
    ...endOf(state),
    ...placeInDividedRequest(state),
    ...cancelOf(state, history),
    ...headOf(state),
    ...placesOf(reading),
    sessions,
    usage,
    createdAt,
    updatedAt,
  };
}
