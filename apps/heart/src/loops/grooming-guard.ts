import { randomUUID } from "node:crypto";
import { CARD_REF, type Card, type Project } from "@boros/shared";
import { z } from "zod";
import type { Db } from "../db/database";
import type { Heart } from "../heart";
import type { HeadAction } from "../sessions/protocol";

/**
 * The action guard of nightly grooming (HEART-33, ADR 0104). A grooming session acts through the normal head card
 * actions, audited afterwards (ADR 0026), but only some of them:
 *
 * - `create_cards`, `update_card` and `cancel_card`, and only on Ready and backlog cards no run holds; anything else (a
 *   `promote_card`, a command, an action on a running, in-review or done card) is refused with the reason.
 * - an `update_card` never changes a priority (the order is the heart's critical path), and one that narrows a card
 *   (fewer acceptance criteria or write scope entries) is a split: the HEART-114 replan narrows the card in place and
 *   creates its remainder as new cards chained to it by dependsOn. A backlog card is split when it is promoted.
 * - a `cancel_card` only cancels a duplicate: its reason starts `duplicate of <ID>`, naming another card that stays open
 *   and that grooming did not create that day (a card is never cancelled and recreated).
 * - at most `loops.dailyCardCap` new cards per project per day, its own and its splits' remainders.
 *
 * A refusal reaches the session as its action's failure and is recorded in the project's digest.
 */

/** The statuses of the cards grooming may change: no fang runs them yet. */
export const GROOMABLE: ReadonlySet<Card["status"]> = new Set(["ready", "backlog"]);

/** The actions a grooming session may send. */
export type GroomingAction = Extract<HeadAction, { action: "create_cards" | "update_card" | "cancel_card" }>;

export function isGroomingAction(action: HeadAction): action is GroomingAction {
  return (
    action.action === "create_cards" || action.action === "update_card" || action.action === "cancel_card"
  );
}

/** How a grooming cancel names the card it duplicates. */
const DUPLICATE = /^duplicate of\s+(\S+?)[.,;:]?(?:\s|$)/i;

const sessionKey = (sessionId: string): string => `grooming.session:${sessionId}`;
const dayKey = (project: string, day: string): string => `grooming.created:${project}:${day}`;

/** Mark a session as a project's grooming session: its actions go through the guard from now on. */
export function markGroomingSession(db: Db, sessionId: string, project: string): void {
  db.kvSet(sessionKey(sessionId), project);
}

/** The project a grooming session grooms; null when the session is no grooming session. */
export function groomingProject(db: Db, sessionId: string | undefined | null): string | null {
  return sessionId ? db.kvGet(sessionKey(sessionId)) : null;
}

/** The day a creation counts toward, in the heart's local time. */
export function groomingDay(now: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * What grooming created in a project on one day: the cards, and the creations admitted and not finished yet, by
 * reservation. A reservation is written before any card is created and dropped once the action ends, so a heart that
 * stops in between still counts what the action may have made.
 */
const DayRecord = z.object({
  created: z.array(z.string()).default([]),
  pending: z.record(z.string(), z.number().int().nonnegative()).default({}),
});
type DayRecord = z.infer<typeof DayRecord>;

function readDay(db: Db, project: string, day: string): DayRecord {
  const raw = db.kvGet(dayKey(project, day));
  if (!raw) return { created: [], pending: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`grooming's record of ${project} on ${day} is unreadable: ${String(e)}`, { cause: e });
  }
  const read = DayRecord.safeParse(parsed);
  if (!read.success)
    throw new Error(`grooming's record of ${project} on ${day} is invalid: ${read.error.message}`);
  return read.data;
}

function changeDay(db: Db, project: string, day: string, change: (r: DayRecord) => DayRecord): void {
  db.tx(() => db.kvSet(dayKey(project, day), JSON.stringify(change(readDay(db, project, day)))));
}

/** The cards grooming created in a project on that day, by id. */
export function groomingCreated(db: Db, project: string, day: string): string[] {
  return readDay(db, project, day).created;
}

/** How many cards count toward that day's cap: those created and those reserved by actions not finished. */
export function groomingUsed(db: Db, project: string, day: string): number {
  const r = readDay(db, project, day);
  return r.created.length + Object.values(r.pending).reduce((a, b) => a + b, 0);
}

/** Whether an update_card narrows the card: fewer acceptance criteria or write scope entries than it has. */
export function narrows(
  card: Card,
  changes: Extract<HeadAction, { action: "update_card" }>["changes"],
): boolean {
  return (
    (changes.acceptance !== undefined && changes.acceptance.length < card.acceptance.length) ||
    (changes.writeScope !== undefined && changes.writeScope.length < card.writeScope.length)
  );
}

/** The card a grooming cancel says it duplicates, when its reason names one in a valid card reference form. */
export function duplicateRef(reason: string): string | null {
  const ref = DUPLICATE.exec(reason.trim())?.[1];
  return ref && CARD_REF.test(ref) ? ref : null;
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
  /** Whether a run holds that card (it may still read Ready while its run prepares). */
  running: boolean;
  /** The card a cancel names as the one it duplicates; null when it names none of the project. */
  duplicateOf: Card | null;
  /** The cards grooming created in the project today. */
  createdToday: readonly string[];
  /** How many cards count toward today's cap. */
  used: number;
  /** `loops.dailyCardCap`. */
  cap: number;
}

const PRIORITY_FIELDS = ["priority", "rank", "priorityCritical"] as const;

/** Why grooming may not run this action; null when it may. */
export function groomingRefusal(c: GroomingCheck): string | null {
  const { action } = c;
  if (!isGroomingAction(action))
    return `grooming may only send create_cards, update_card and cancel_card, not ${action.action}`;
  if (c.actionProject !== c.project) return `grooming of ${c.project} acts only on its own project`;
  const room = Math.max(0, c.cap - c.used);
  const capReached = `the daily card cap (loops.dailyCardCap = ${c.cap}) is reached: grooming created or is creating ${c.used} card(s) in ${c.project} today`;
  if (action.action === "create_cards") {
    if (action.project !== undefined && action.project !== c.project)
      return `grooming of ${c.project} creates cards only in ${c.project}`;
    if (action.cards.length > room) return `${capReached}, so ${action.cards.length} more cannot be created`;
    return null;
  }
  const card = c.card;
  if (!card) return `grooming found no card ${action.card}`;
  if (c.running) return `${card.id} is running: grooming acts only on Ready and backlog cards`;
  if (!GROOMABLE.has(card.status))
    return `${card.id} is ${card.status}: grooming acts only on Ready and backlog cards`;
  if (action.action === "update_card") {
    const priority = PRIORITY_FIELDS.filter((f) => action.changes[f] !== undefined);
    if (priority.length > 0)
      return `grooming never changes priorities (${priority.join(", ")}): the order is the heart's critical path (ADR 0104)`;
    if (!narrows(card, action.changes)) return null;
    if (card.status === "backlog")
      return `${card.id} is in the backlog: a backlog card too large is split by the replan when it is promoted`;
    if (room < 1) return `${capReached}, so ${card.id} cannot be split`;
    return null;
  }
  const ref = duplicateRef(action.reason);
  if (!ref)
    return `grooming cancels only duplicates, with the reason "duplicate of <ID>" naming a card (#12, web#12 or WEB-3); narrow a card too large with update_card instead`;
  const kept = c.duplicateOf;
  if (!kept) return `${card.id} is cancelled as a duplicate of ${ref}, which is no card of ${c.project}`;
  if (kept.id === card.id) return `${card.id} cannot be a duplicate of itself`;
  if (kept.status === "cancelled" || kept.status === "done")
    return `${kept.id} is ${kept.status}: of two duplicates one stays open, so ${card.id} is kept`;
  if (c.createdToday.includes(kept.id))
    return `${kept.id} was created by grooming today: a card is never cancelled and recreated; narrow ${card.id} with update_card instead`;
  return null;
}

/** A grooming action the guard let through, with what it holds until it ends. */
export interface GroomingPass {
  /** The project the session grooms. */
  project: Project;
  /** The card an update_card narrows: it is split by the replan instead of being edited. */
  split: Card | null;
  /** Cards it may still create today. */
  room: number;
  /** Count a card the action created toward the daily cap, on the day it is created. */
  created(card: Card): void;
  /** Free the cards it holds and drop its reservation: call it once the action ended, however. */
  release(): void;
}

/** What a refusal is recorded and logged under: the action, and its card when it names one in a valid form. */
function refusedWhat(action: HeadAction): string {
  const card = "card" in action && typeof action.card === "string" ? action.card : null;
  return `${action.action}${card && CARD_REF.test(card) ? ` on ${card}` : ""}`;
}

/**
 * Record a grooming refusal in the project's digest and the heart's log, and resolve to what the session is told.
 * The reason names only validated card ids, never the session's raw text.
 */
export function recordGroomingRefusal(h: Heart, project: string, action: HeadAction, reason: string): string {
  const what = refusedWhat(action);
  h.digest.recordNote(project, {
    ref: `grooming-refused:${randomUUID()}`,
    title: `Grooming: ${what} refused`,
    detail: reason,
  });
  h.d.log?.warn(`grooming of ${project}: ${what} refused: ${reason}`);
  return `${action.action} refused: ${reason}`;
}

/**
 * The refusal of an action a grooming session sent that is none of its three (a command, an action waiting for the
 * user, any other): checked before such an action runs or waits, recorded, and resolved to what the session is told.
 * Null when the session is no grooming session or the action is one of its three (`guardGrooming` judges those).
 */
export function refuseOutsideGrooming(
  h: Heart,
  origin: string | undefined | null,
  action: HeadAction,
): string | null {
  const project = groomingProject(h.d.db, origin);
  if (!project || isGroomingAction(action)) return null;
  return recordGroomingRefusal(
    h,
    project,
    action,
    `grooming may only send create_cards, update_card and cancel_card, not ${action.action}`,
  );
}

/**
 * Judge an action a session sent: null when the session is no grooming session (nothing to check). Otherwise the action
 * is refused (recorded in the project's digest and thrown, so the session hears it as its action's failure) or may run:
 * the pass holds its cards against a run starting and against another edit (`editing`) and reserves its creations,
 * until `release`.
 */
export async function guardGrooming(
  h: Heart,
  actionProject: string | null,
  action: HeadAction,
  origin: string | undefined,
): Promise<GroomingPass | null> {
  const slug = groomingProject(h.d.db, origin);
  if (!slug) return null;
  const held: string[] = [];
  const free = (): void => {
    for (const key of held) h.editing.delete(key);
  };
  const hold = (card: Card): void => {
    const key = `${slug}/${card.id}`;
    if (held.includes(key)) return;
    if (h.editing.has(key)) throw new Error(`another change of ${card.id} is being saved: try again`);
    h.editing.add(key);
    held.push(key);
  };
  try {
    const project = h.projects.list().find((p) => p.slug === slug);
    if (!project) throw new Error(`grooming's project ${slug} is not registered`);
    const ownCard =
      actionProject === slug && (action.action === "update_card" || action.action === "cancel_card");
    // The cards are held first and read again after: what is checked is what the action changes.
    let card = ownCard ? await h.findCard(project, action.card) : null;
    const ref = action.action === "cancel_card" && ownCard ? duplicateRef(action.reason) : null;
    let duplicateOf = ref ? await findOrNull(h, project, ref) : null;
    if (card) hold(card);
    if (duplicateOf) hold(duplicateOf);
    if (card) card = await h.findCard(project, card.id);
    if (duplicateOf) duplicateOf = await h.findCard(project, duplicateOf.id);
    const day = groomingDay(h.now());
    const used = groomingUsed(h.d.db, slug, day);
    const cap = h.d.settings.get().loops.dailyCardCap;
    const refused = groomingRefusal({
      project: slug,
      actionProject,
      action,
      card,
      running: card !== null && h.running.has(`${slug}/${card.id}`),
      duplicateOf,
      createdToday: groomingCreated(h.d.db, slug, day),
      used,
      cap,
    });
    if (refused) throw new Error(recordGroomingRefusal(h, slug, action, refused));
    const room = Math.max(0, cap - used);
    const split = action.action === "update_card" && card && narrows(card, action.changes) ? card : null;
    // The creations it may make are reserved before any is made (write-ahead): a stop in between still counts them.
    const reserving = action.action === "create_cards" ? action.cards.length : split ? room : 0;
    const token = randomUUID();
    if (reserving > 0)
      changeDay(h.d.db, slug, day, (r) => ({ ...r, pending: { ...r.pending, [token]: reserving } }));
    let released = false;
    return {
      project,
      split,
      room,
      created: (c) =>
        changeDay(h.d.db, slug, groomingDay(h.now()), (r) =>
          r.created.includes(c.id) ? r : { ...r, created: [...r.created, c.id] },
        ),
      release: () => {
        if (released) return;
        released = true;
        free();
        if (reserving > 0)
          changeDay(h.d.db, slug, day, (r) => ({
            ...r,
            pending: Object.fromEntries(Object.entries(r.pending).filter(([k]) => k !== token)),
          }));
      },
    };
  } catch (e) {
    free();
    throw e;
  }
}

/** The card a reference names, or null when the project has none by it. */
async function findOrNull(h: Heart, project: Project, ref: string): Promise<Card | null> {
  const cards = await h.cards(project);
  try {
    return await h.findCard(project, ref);
  } catch (e) {
    // Only a card that is not there is "no card"; a failed read of a known card fails the action with its reason.
    if (cards.some((c) => c.id === ref || c.alias === ref)) throw e;
    return null;
  }
}

/**
 * Split a Ready card grooming found too large with the HEART-114 replan, the one splitting routine (ADR 0104): the card
 * is narrowed in place and its remainder becomes new cards chained to it by dependsOn, each audited with undo. The
 * remainder counts toward the daily cap. Resolves to what the session is told.
 */
export async function splitForGrooming(
  h: Heart,
  pass: GroomingPass,
  card: Card,
  reason: string,
): Promise<string> {
  const r = await h.replan(
    pass.project,
    card,
    `${reason} (nightly grooming found ${card.id} too large; at most ${pass.room} new card(s) may be created today, so split it into at most ${pass.room + 1} pieces)`,
  );
  if (!r.ok) throw new Error(`the replan could not split ${card.id}: ${r.reason}`);
  const rest = r.pieces.filter((p) => p.id !== card.id);
  for (const piece of rest) pass.created(piece);
  return `Split ${card.id} with the replan: it is narrowed in place, and ${rest.map((p) => p.id).join(", ")} follow it (dependsOn).`;
}
