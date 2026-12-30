import {
  CommandIdSchema,
  CommitIdSchema,
  EffectIdSchema,
  InstantSchema,
  OrganizationIdSchema,
  ParkReasonSchema,
  ProjectIdSchema,
  RunUsageSchema,
  StreamIdSchema,
} from "@boros/kernel";
import { z } from "zod";
import { changedNothing, lastEndOf, openingOf, sessionsOf, stateOf, usageOf } from "../log/history.ts";
import { describeParkReason } from "../merge/change-record.ts";
import { replaceFactsInIntent } from "../merge/facts-in-intent.ts";
import type { PendingEffect, StoredEvent } from "../ports.ts";
import { cutIntentToShow, IntentShownSchema } from "../requests/intent-shown.ts";

/**
 * What boros tells the outside when a stream is over. boros asks nobody anything, so this is how
 * its owner learns that work reached the trunk, or stopped and why.
 */
export const NoticeSchema = z.object({
  /** The same for every delivery of one notice, so whoever receives it twice can tell. */
  id: EffectIdSchema,
  organization: OrganizationIdSchema,
  project: ProjectIdSchema,
  stream: StreamIdSchema,
  /**
   * The command that opened the stream. A place where work is asked gives that command an id of
   * its own, and tells by it that the stream is the one it asked for, whatever the stream is called.
   */
  openedBy: CommandIdSchema.optional(),
  ending: z.enum(["merged", "parked"]),
  intent: IntentShownSchema.optional(),
  /** The commit of the trunk that holds the work, when it got there. */
  commit: CommitIdSchema.optional(),
  /**
   * Present on work that reached the trunk with a change that changes no file: the request already
   * held, and nothing was changed. Whoever is told only that the work merged would think it was done.
   */
  changedNothing: z.literal(true).optional(),
  /** Why the stream stopped, when it did. */
  reason: ParkReasonSchema.optional(),
  detail: z.string().optional(),
  sessions: z.number().int().nonnegative(),
  usage: RunUsageSchema,
  at: InstantSchema,
});
export type Notice = z.infer<typeof NoticeSchema>;

/** The notice of the end of a stream, from its events. Nothing when the stream is not over. */
export function noticeOf(pending: PendingEffect, history: readonly StoredEvent[]): Notice | undefined {
  const state = stateOf(history);
  // why: a notice sent after the trunk was read tells the end of the stream; held by "is the instant of the entry in a notice that is told after the trunk was read"
  const last = lastEndOf(history);
  if (!last || (state.status !== "merged" && state.status !== "parked")) return undefined;
  const first = history[0]?.body;
  const intent = first?.type === "StreamOpened" || first?.type === "StreamPlanned" ? first.intent : undefined;
  return {
    id: pending.id,
    organization: pending.origin.organization,
    project: pending.origin.project,
    stream: pending.stream,
    openedBy: openingOf(history),
    ending: state.status,
    intent: intent && cutIntentToShow(replaceFactsInIntent(intent, history)),
    ...(state.status === "merged"
      ? { commit: state.commit, ...(changedNothing(history) ? { changedNothing: true } : {}) }
      : { reason: state.reason, detail: describeParkReason(state.reason) }),
    sessions: sessionsOf(history),
    usage: usageOf(history),
    at: last.meta.occurredAt,
  };
}
