import { z } from "zod";
import { ISSUE_CARD_ID, LEGACY_CARD_ID } from "./card-ref";
import { CardStatus, CardType, IncidentState } from "./domain";
import { COMMANDS } from "./protocol";
import { EventName, NotificationLevel, RuntimeId } from "./settings";
import { SIGNAL_SEVERITIES } from "./signals";

/** Who did what an event records: the user, the heart itself, or the agent of a kind of session. */
export const EVENT_ACTORS = ["user", "heart", "head", "fang", "chew", "judge", "rescue", "research"] as const;
export const EventActor = z.enum(EVENT_ACTORS);
export type EventActor = z.infer<typeof EventActor>;

/** Every command boros takes: the app's, plus `lick` and `resume`. */
const EventCommand = z.enum([...COMMANDS, "lick", "resume"]);
const QuotaWindowName = z.enum(["session", "weekly"]);

/** The stretches of a card's run the runner records (HEART-165). */
export const CARD_PHASES = ["fang", "review", "fix", "ci", "merge", "quota"] as const;
export type CardPhase = (typeof CARD_PHASES)[number];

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
  /**
   * A stretch of the runner's work on a card started or ended (HEART-165): a fang session working, a chew review, a
   * fix of review findings, a wait for CI, a merge, or a pause for quota. Each is its own interval, so the time the
   * card spent waiting is never counted as working. `attempt` is the card's attempt (HEART-69) the phase belongs to.
   */
  "card.phase_changed": z.object({
    phase: z.enum(CARD_PHASES),
    state: z.enum(["started", "ended"]),
    attempt: z.number().int().positive(),
    session: z.string().min(1).nullable(),
    runtime: z.string().min(1).nullable(),
    model: z.string().min(1).nullable(),
  }),
  "heart.started": z.object({ version: z.string().min(1) }),
  "heart.stopped": z.object({ version: z.string().min(1) }),
  "eat.changed": z.object({
    state: z.enum(["eating", "paused", "idle"]),
    /** Why it is paused; null otherwise. */
    reason: z.enum(["usage", "bask"]).nullable(),
  }),
  /** A runtime refused work: its window is used up. */
  "quota.refused": z.object({
    runtime: RuntimeId,
    window: QuotaWindowName,
    resetsAt: z.iso.datetime().nullable(),
  }),
  "quota.reset": z.object({ runtime: RuntimeId, window: QuotaWindowName }),
  /** The runtime's plan or limits changed: its readings were cleared. */
  "quota.limits_changed": z.object({ runtime: RuntimeId }),
  "connectivity.changed": z.object({ state: z.enum(["online", "offline", "github_down"]) }),
  /**
   * The board of `project` was brought level with GitHub (boros#1374): its cards were listed, or GitHub confirmed
   * nothing changed. The board SLO is measured from these. A system event (subject project ""), so a project's
   * Activity is not flooded with one line per reconcile.
   */
  "board.listed": z.object({ project: z.string().min(1) }),
  /** GitHub's read budget holds new cards until `until`; null when the hold ends. */
  "budget.hold_changed": z.object({ until: z.iso.datetime().nullable() }),
  "command.run": z.object({ command: EventCommand, result: z.enum(["ok", "refused", "failed"]) }),
  /** A message the user wrote, by reference: its text stays in the chat. */
  "user.message": z.object({ message: z.uuid(), session: z.string().min(1) }),
  /** An incident changed state (HEART-98): `from` is null when it opens. Its summary stays in the incidents table. */
  "incident.changed": z.object({
    incident: z.number().int().positive(),
    detector: z.string().min(1),
    from: IncidentState.nullable(),
    to: IncidentState,
    severity: z.enum(SIGNAL_SEVERITIES),
    count: z.number().int().min(1),
  }),
  /** A notification, by reference: its text stays in the Inbox. */
  "notification.created": z.object({
    notification: z.uuid(),
    event: EventName,
    level: NotificationLevel,
  }),
} as const;

export type EventKind = keyof typeof EVENT_DATA;
export const EventKind = z.enum(Object.keys(EVENT_DATA) as [EventKind, ...EventKind[]]);
export type EventData<K extends EventKind> = z.infer<(typeof EVENT_DATA)[K]>;

/** What every event has besides its kind and data. */
export const EventSubject = z
  .object({
    /** The project's slug; "" for an event about boros as a whole. */
    project: z.string(),
    /**
     * The card it is about, by its id when the event happened (`repo#number`, or an old `AREA-N`): such an event is
     * kept with the card. Null for a system event, pruned with age.
     */
    card: z
      .string()
      .refine((id) => ISSUE_CARD_ID.test(id) || LEGACY_CARD_ID.test(id), "repo#number or AREA-N")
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

/** A page of the log read by `seq` (GET …/events?after=seq): `after` is the last `seq` the reader has. */
export const EventsQuery = z.object({
  after: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type EventsQuery = z.infer<typeof EventsQuery>;

export interface EventPage {
  /** Oldest first. An event this release cannot read is left out. */
  events: LoggedEvent[];
  /** The `after` of the next page: the last `seq` this one covers, or the one asked for when there is none. */
  next: number;
  /** Whether events past `next` are already stored. */
  more: boolean;
}
