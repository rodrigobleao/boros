import { z } from "zod";
import { CardStatus } from "./domain";
import { RuntimeId } from "./settings";

/**
 * What a watch waits for (boros#797). A closed list: a head names one of these, and anything else is refused with
 * the list of valid ones. Conditions read the event log only, so waiting costs no model call.
 */
export const WatchCondition = z.discriminatedUnion("type", [
  /** Every listed card is done (merged). */
  z.object({ type: z.literal("cards_done"), cards: z.array(z.string().min(1)).min(1).max(50) }),
  /** One card reaches a status (`blocked`, `needs_decision`, `done`…). */
  z.object({ type: z.literal("card_status"), card: z.string().min(1), status: CardStatus }),
  /** A runtime's quota window resets. */
  z.object({ type: z.literal("quota_reset"), runtime: RuntimeId }),
]);
export type WatchCondition = z.infer<typeof WatchCondition>;

export const WATCH_CONDITION_TYPES = ["cards_done", "card_status", "quota_reset"] as const;

/** The valid conditions, one line each, as the refusal of an unknown one lists them. */
export const WATCH_CONDITION_HELP: Record<(typeof WATCH_CONDITION_TYPES)[number], string> = {
  cards_done: '{"type":"cards_done","cards":["repo#1","repo#2"]} - every card is done',
  card_status: '{"type":"card_status","card":"repo#1","status":"blocked"} - the card reaches the status',
  quota_reset: '{"type":"quota_reset","runtime":"claude"} - the runtime\'s quota window resets',
};

/** Parses a condition; an unknown or malformed one is an error that names the valid conditions. */
export function parseWatchCondition(
  input: unknown,
): { ok: true; condition: WatchCondition } | { ok: false; error: string } {
  const parsed = WatchCondition.safeParse(input);
  if (parsed.success) return { ok: true, condition: parsed.data };
  const type = typeof input === "object" && input !== null ? (input as { type?: unknown }).type : undefined;
  const known = WATCH_CONDITION_TYPES.find((t) => t === type);
  const valid = WATCH_CONDITION_TYPES.map((t) => `${t}: ${WATCH_CONDITION_HELP[t]}`).join("; ");
  if (!known)
    return {
      ok: false,
      error: `Unknown condition ${JSON.stringify(type ?? null)}. Valid conditions: ${valid}`,
    };
  const why = parsed.error.issues.map((i) => `${i.path.join(".") || "condition"}: ${i.message}`).join("; ");
  return { ok: false, error: `Invalid ${known} condition (${why}). Expected ${WATCH_CONDITION_HELP[known]}` };
}

export const WATCH_KINDS = ["watch", "goal"] as const;
/** A stored watch's states (apps/heart/src/watches/state-rules.md); only an active one is listed and sent. */
export const WATCH_STATES = ["active", "fired", "expired", "cancelled"] as const;
export type WatchState = (typeof WATCH_STATES)[number];

/** One goal card as the pinned checklist shows it. */
export const GoalItem = z.object({
  card: z.string(),
  title: z.string(),
  status: z.string().nullable(),
  /** Why the card waits, when it does. */
  waiting: z.string().nullable(),
});
export type GoalItem = z.infer<typeof GoalItem>;

/** An active watch or goal as the heart sends it to the chat it belongs to. */
export const Watch = z.object({
  id: z.string(),
  kind: z.enum(WATCH_KINDS),
  project: z.string(),
  /** The chat a watch wakes, and a goal is pinned in. */
  session: z.string(),
  title: z.string(),
  condition: WatchCondition,
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  /** A goal: its cards in run order, each with its state and why it waits; empty for a watch. */
  items: z.array(GoalItem),
});
export type Watch = z.infer<typeof Watch>;

/** "2 h 5 min", "45 s": how long a goal took. */
export function watchDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 === 0 ? `${h} h` : `${h} h ${m % 60} min`;
}
