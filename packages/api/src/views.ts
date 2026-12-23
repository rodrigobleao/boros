import { labelOf, openedAs, placesOf, type StoredEvent, type StreamReading } from "@boros/application";
import {
  ActorSchema,
  AssumptionsSchema,
  CommitIdSchema,
  InstantSchema,
  IntentSchema,
  ParkReasonSchema,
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
  /**
   * Where the stream is: queued, planning, ready, running, verifying, diagnosing, replanning,
   * sealing, assessing, reviewing, integrating, reverifying, stopping, merged, parked. boros may
   * come to say others: a client shows one it does not know as it is, and tells the end of a stream
   * by `commit` and `reason`.
   */
  status: z.string(),
  intent: IntentSchema.optional(),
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
  /** Where a parked stream was when it stopped, which is where it goes on from if it is taken up again. */
  stoppedAt: z.string().optional(),
  /** The commit of the stream that its change is judged by: the one under review, or the one that a parked stream keeps. */
  head: CommitIdSchema.optional(),
  /** The commit of the trunk that holds the work, once it is there. */
  commit: CommitIdSchema.optional(),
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

function waitOf(state: StreamState): Part {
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

/** What the request said, and what boros took for granted when it planned it. */
function askedOf(history: readonly StoredEvent[]): Part {
  const first = history[0]?.body;
  const intent = first?.type === "StreamOpened" || first?.type === "StreamPlanned" ? first.intent : undefined;
  const planned = history.findLast((event) => event.body.type === "StreamPlanned")?.body;
  const assumptions = planned?.type === "StreamPlanned" ? planned.assumptions : undefined;
  // boros never says how far its own change may go, so a tier in the log of its own work holds it to nothing.
  const { own, autonomy } = openedAs(history);
  return {
    ...(intent === undefined ? {} : { intent }),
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
    ...waitOf(state),
    ...endOf(state),
    ...headOf(state),
    ...placesOf(reading),
    sessions,
    usage,
    createdAt,
    updatedAt,
  };
}
