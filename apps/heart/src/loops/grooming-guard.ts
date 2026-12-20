import { randomUUID } from "node:crypto";
import type { Card } from "@boros/shared";
import type { Db } from "../db/database";
import type { Heart } from "../heart";
import type { HeadAction } from "../sessions/protocol";

/**
 * The action guard of nightly grooming (HEART-33, ADR 0104). A grooming session acts through the normal head card
 * actions, audited afterwards (ADR 0026), but only some of them:
 *
 * - `create_cards`, `update_card` and `cancel_card`, and only on Ready and backlog cards; anything else (a
 *   `promote_card`, an action on a running, in-review or done card) is refused with the reason.
 * - a `cancel_card` only cancels a duplicate: its reason starts `duplicate of <ID>`, naming another card that is kept
 *   and that grooming did not create itself (a card too large is narrowed in place, never cancelled and recreated).
 * - at most `loops.dailyCardCap` new cards per project per day.
 *
 * A refusal reaches the session as its action's failure and is recorded in the project's digest.
 */

/** The statuses of the cards grooming may change: no fang runs them yet. */
export const GROOMABLE: ReadonlySet<Card["status"]> = new Set(["ready", "backlog"]);

/** How a grooming cancel names the card it duplicates. */
const DUPLICATE = /^duplicate of\s+([^\s,.;:]+)/i;

const sessionKey = (sessionId: string): string => `grooming.session:${sessionId}`;
const createdKey = (project: string, day: string): string => `grooming.created:${project}:${day}`;

/** Mark a session as a project's grooming session: its actions go through the guard from now on. */
export function markGroomingSession(db: Db, sessionId: string, project: string): void {
  db.kvSet(sessionKey(sessionId), project);
}

/** The project a grooming session grooms; null when the session is no grooming session. */
export function groomingProject(db: Db, sessionId: string | undefined): string | null {
  return sessionId ? db.kvGet(sessionKey(sessionId)) : null;
}

/** The day a creation counts toward, in the heart's local time. */
export function groomingDay(now: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The cards grooming created in a project on that day, by id. */
export function groomingCreated(db: Db, project: string, day: string): string[] {
  const raw = db.kvGet(createdKey(project, day));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch (e) {
    throw new Error(`grooming's created cards of ${project} on ${day} are unreadable: ${String(e)}`, {
      cause: e,
    });
  }
}

/** Count a card grooming created toward the project's daily cap. */
export function recordGroomingCreation(db: Db, project: string, day: string, card: string): void {
  const created = groomingCreated(db, project, day);
  if (!created.includes(card)) db.kvSet(createdKey(project, day), JSON.stringify([...created, card]));
}

/** What the guard knows when it judges one action. */
export interface GroomingCheck {
  /** The project the session grooms. */
  project: string;
  /** The project the action runs in (its chat's). */
  actionProject: string | null;
  action: HeadAction;
  /** The card a card action acts on. */
  card: Card | null;
  /** The card a cancel names as the one it duplicates, or why it could not be read. */
  duplicateOf: Card | { missing: string } | null;
  /** The cards grooming created in the project today. */
  createdToday: readonly string[];
  /** `loops.dailyCardCap`. */
  cap: number;
}

/** The card a grooming cancel says it duplicates, as written; null when its reason names none. */
export function duplicateRef(reason: string): string | null {
  return DUPLICATE.exec(reason.trim())?.[1] ?? null;
}

/** Why grooming may not run this action; null when it may. */
export function groomingRefusal(c: GroomingCheck): string | null {
  const { action } = c;
  if (action.action !== "create_cards" && action.action !== "update_card" && action.action !== "cancel_card")
    return `grooming may only send create_cards, update_card and cancel_card, not ${action.action}`;
  if (c.actionProject !== c.project) return `grooming of ${c.project} acts only on its own project`;
  if (action.action === "create_cards") {
    if (action.project !== undefined && action.project !== c.project)
      return `grooming of ${c.project} creates cards only in ${c.project}`;
    const room = Math.max(0, c.cap - c.createdToday.length);
    if (action.cards.length > room)
      return `the daily card cap (loops.dailyCardCap = ${c.cap}) is reached: grooming created ${c.createdToday.length} card(s) in ${c.project} today, so ${action.cards.length} more cannot be created`;
    return null;
  }
  const card = c.card;
  if (!card) return `grooming found no card ${action.card}`;
  if (!GROOMABLE.has(card.status))
    return `${card.id} is ${card.status}: grooming acts only on Ready and backlog cards`;
  if (action.action !== "cancel_card") return null;
  const ref = duplicateRef(action.reason);
  if (!ref)
    return `grooming cancels only duplicates, with the reason "duplicate of <ID>"; narrow a card too large with update_card instead`;
  const kept = c.duplicateOf;
  if (!kept || "missing" in kept)
    return `${card.id} is cancelled as a duplicate of ${ref}, which is no card of ${c.project}${kept ? ` (${kept.missing})` : ""}`;
  if (kept.id === card.id) return `${card.id} cannot be a duplicate of itself`;
  if (kept.status === "cancelled")
    return `${kept.id} is cancelled: ${card.id} is kept, since one of two duplicates must stay`;
  if (c.createdToday.includes(kept.id))
    return `${kept.id} was created by grooming today: a card is never cancelled and recreated; narrow ${card.id} with update_card and create only its remainder`;
  return null;
}

/** What `executeNow` does with a grooming session's action that may run. */
export interface GroomingPass {
  /** Count a card the action created toward the daily cap. */
  created(card: Card): void;
}

/**
 * Judge an action a session sent: null when the session is no grooming session (nothing to check); otherwise the
 * action may run and the returned pass counts its creations, or it is refused: the refusal is recorded in the
 * project's digest and thrown, so the session hears it as its action's failure.
 */
export async function guardGrooming(
  h: Heart,
  actionProject: string | null,
  action: HeadAction,
  origin: string | undefined,
): Promise<GroomingPass | null> {
  const project = groomingProject(h.d.db, origin);
  if (!project) return null;
  const day = groomingDay(h.now());
  const createdToday = groomingCreated(h.d.db, project, day);
  const own = h.projects.list().find((p) => p.slug === project);
  const onCard =
    own && actionProject === project && (action.action === "update_card" || action.action === "cancel_card")
      ? action.card
      : null;
  // A card that cannot be read fails the action with the reason, as it would without grooming.
  const card = own && onCard ? await h.findCard(own, onCard) : null;
  const ref = action.action === "cancel_card" ? duplicateRef(action.reason) : null;
  const duplicateOf =
    own && ref
      ? await h
          .findCard(own, ref)
          .catch((e: unknown) => ({ missing: e instanceof Error ? e.message : String(e) }))
      : null;
  const refused = groomingRefusal({
    project,
    actionProject,
    action,
    card,
    duplicateOf,
    createdToday,
    cap: h.d.settings.get().loops.dailyCardCap,
  });
  if (refused) {
    const subject = "card" in action && typeof action.card === "string" ? ` on ${action.card}` : "";
    h.digest.recordNote(project, {
      ref: `grooming-refused:${randomUUID()}`,
      title: `Grooming: ${action.action}${subject} refused`,
      detail: refused,
    });
    h.d.log?.warn(`grooming of ${project}: ${action.action}${subject} refused: ${refused}`);
    throw new Error(`${action.action} refused: ${refused}`);
  }
  return { created: (c) => recordGroomingCreation(h.d.db, project, day, c.id) };
}
