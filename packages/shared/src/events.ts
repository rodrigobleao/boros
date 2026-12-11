import { z } from "zod";
import { CardStatus, CardType } from "./domain";

/** Who did what an event records: the user, the heart itself, or the agent of a kind of session. */
export const EVENT_ACTORS = ["user", "heart", "head", "fang", "chew", "judge", "rescue", "research"] as const;
export const EventActor = z.enum(EVENT_ACTORS);
export type EventActor = z.infer<typeof EventActor>;

/**
 * Every event kind with the shape of its data: a closed union (ADR 0072). A new kind is added here and nowhere else.
 * Appending refuses unknown fields; reading drops them, so an older release still reads a newer one's events. Data
 * holds ids, statuses and versions, never free text from the user, personal data or tokens. A `card.` kind names its
 * card.
 */
export const EVENT_DATA = {
  "card.created": z.object({ type: CardType }),
  "card.status_changed": z.object({ from: CardStatus.nullable(), to: CardStatus }),
  "card.merged": z.object({ pr: z.number().int().positive() }),
  "heart.started": z.object({ version: z.string().min(1) }),
  "heart.stopped": z.object({ version: z.string().min(1) }),
} as const;

export type EventKind = keyof typeof EVENT_DATA;
export const EventKind = z.enum(Object.keys(EVENT_DATA) as [EventKind, ...EventKind[]]);
export type EventData<K extends EventKind> = z.infer<(typeof EVENT_DATA)[K]>;

/** What every event has besides its kind and data. */
export const EventSubject = z
  .object({
    /** The project's slug; "" for an event about boros as a whole. */
    project: z.string(),
    /** The card it is about: such an event is kept with the card. Null for a system event, pruned with age. */
    card: z
      .string()
      .regex(/^[A-Z][A-Z0-9]*-\d+$/)
      .nullable(),
    actor: EventActor,
  })
  .strict();
export type EventSubject = z.infer<typeof EventSubject>;

/** An event to append. */
export type NewEvent = {
  [K in EventKind]: EventSubject & { kind: K; data: EventData<K> };
}[EventKind];

/** An event as stored: `seq` only grows and is never reused, `at` is when it was appended (ISO 8601). */
export type LoggedEvent = NewEvent & { seq: number; at: string };
