import { randomUUID } from "node:crypto";
import { CARD_REF, type Card, type Project } from "@boros/shared";
import { z } from "zod";
import type { Db } from "../db/database";
import type { Heart } from "../heart";
import { CLOCK_SKEW_MS, sameTitle } from "../heart/head-batches";
import { splitKey } from "../pipeline/replan";
import { scopeMatcher } from "../pipeline/write-request";
import { isLongTerm } from "../scheduler/promotion";
import { isGlob } from "../scheduler/scope-refresh";
import type { HeadAction } from "../sessions/protocol";

/**
 * The action guard of nightly grooming (HEART-33, ADR 0104). A grooming session acts through the normal head card
 * actions, audited afterwards (ADR 0026), but only some of them:
 *
 * - `create_cards`, `update_card` and `cancel_card`, and only on Ready and backlog cards no run holds; anything else (a
 *   `promote_card`, a command, an action on a running, in-review or done card) is refused with the reason.
 * - an `update_card` never moves a long-term backlog card to the near-term lane (ADR 0109: only the user releases it,
 *   and a near-term card is promoted by the tick), never changes a priority (the order is the heart's critical path),
 *   and it may add to a card's acceptance criteria and write scope but never take from them: one that drops or
 *   replaces a criterion or a scope entry narrows the card, and is a split. The HEART-114 replan, the one splitting
 *   routine, then narrows the card in place and creates its remainder as new cards chained to it by dependsOn, within
 *   the daily cap.
 * - a `cancel_card` only cancels a duplicate: its reason starts `duplicate of <ID>`, naming another card that is open
 *   and that grooming did not create that day (a card is never cancelled and recreated).
 * - at most `loops.dailyCardCap` new cards per project per day, its own and its splits' remainders, each counted on the
 *   day it is created.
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

type CardChanges = Extract<HeadAction, { action: "update_card" }>["changes"];

/** How a grooming cancel names the card it duplicates. */
const DUPLICATE = /^duplicate of\s+(\S+?)[.,;:]?(?:\s|$)/i;

/** The most pieces one replan answers with (pipeline/replan.ts ReplanAnswer). */
const MAX_PIECES = 10;

const sessionKey = (sessionId: string): string => `grooming.session:${sessionId}`;
const dayKey = (project: string, day: string): string => `grooming.created:${project}:${day}`;
const pendingKey = (project: string): string => `grooming.pending:${project}`;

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

/** The day a card was created on; a card without a readable creation time counts today. */
function createdDay(card: Pick<Card, "createdAt">, now: Date): string {
  const at = new Date(card.createdAt);
  return groomingDay(Number.isNaN(at.getTime()) ? now : at);
}

/** The cards grooming created in a project on one day. */
const DayRecord = z.object({ created: z.array(z.string()).default([]) });

/**
 * The creations a grooming action was let through for and has not finished: written before its first card is created
 * (write-ahead) and dropped when the action ends. One a stopped heart left behind is settled against the board
 * (`settleGroomingLeftovers`): what it says is enough to find the cards the action made.
 */
const Pending = z.object({
  /** The day its creations are held on: the day they are created. */
  day: z.string(),
  /** How many cards it may still create. */
  count: z.number().int().nonnegative(),
  /** When the action was let through. */
  at: z.string(),
  /** A create_cards: the cards it asked for. */
  cards: z.array(z.object({ repo: z.string(), title: z.string() })).optional(),
  /** A split: the card, and its split record (kv `split-of:`) as it was before. */
  split: z.object({ card: z.string(), before: z.string().nullable() }).optional(),
});
type Pending = z.infer<typeof Pending>;
const PendingRecord = z.record(z.string(), Pending);

function readJson<T>(db: Db, key: string, schema: z.ZodType<T>, empty: T, what: string): T {
  const raw = db.kvGet(key);
  if (!raw) return empty;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`grooming's record of ${what} is unreadable: ${String(e)}`, { cause: e });
  }
  const read = schema.safeParse(parsed);
  if (!read.success) throw new Error(`grooming's record of ${what} is invalid: ${read.error.message}`);
  return read.data;
}

/** The cards grooming created in a project on that day, by id. */
export function groomingCreated(db: Db, project: string, day: string): string[] {
  return readJson(db, dayKey(project, day), DayRecord, { created: [] }, `${project} on ${day}`).created;
}

function addCreated(db: Db, project: string, day: string, id: string): void {
  const created = groomingCreated(db, project, day);
  if (!created.includes(id)) db.kvSet(dayKey(project, day), JSON.stringify({ created: [...created, id] }));
}

function readPending(db: Db, project: string): Record<string, Pending> {
  return readJson(db, pendingKey(project), PendingRecord, {}, `${project}'s creations under way`);
}

function writePending(db: Db, project: string, pending: Record<string, Pending>): void {
  db.kvSet(pendingKey(project), JSON.stringify(pending));
}

/** How many cards count toward that day's cap: those created and those held by actions not finished. */
export function groomingUsed(db: Db, project: string, day: string): number {
  const held = Object.values(readPending(db, project))
    .filter((p) => p.day === day)
    .reduce((n, p) => n + p.count, 0);
  return groomingCreated(db, project, day).length + held;
}

/** The actions of each heart that hold creations now: a pending record of none of them was left by a stopped heart. */
const liveActions = new WeakMap<Heart, Set<string>>();

function liveOf(h: Heart): Set<string> {
  let live = liveActions.get(h);
  if (!live) {
    live = new Set();
    liveActions.set(h, live);
  }
  return live;
}

/**
 * Whether an update_card narrows the card: it drops or replaces an acceptance criterion, or leaves out part of the
 * write scope (an entry the new scope neither lists nor covers). Adding to either narrows nothing.
 */
export function narrows(card: Card, changes: CardChanges): boolean {
  const { acceptance, writeScope } = changes;
  if (acceptance !== undefined) {
    const kept = new Set(acceptance.map((a) => a.trim()));
    if (card.acceptance.some((a) => !kept.has(a.trim()))) return true;
  }
  if (writeScope !== undefined) {
    const covers = scopeMatcher({ repo: card.repo, writeScope });
    if (card.writeScope.some((entry) => !writeScope.includes(entry) && (isGlob(entry) || !covers(entry))))
      return true;
  }
  return false;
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
/** What an update_card that narrows a card may carry: what the card keeps, proposed to the replan. */
const SPLIT_FIELDS: ReadonlySet<string> = new Set([
  "title",
  "description",
  "descriptionAppend",
  "acceptance",
  "writeScope",
]);

function capReached(project: string, cap: number, used: number, day?: string): string {
  return `the daily card cap (loops.dailyCardCap = ${cap}) is reached: grooming created or is creating ${used} card(s) in ${project} ${day ? `on ${day}` : "today"}`;
}

/** Why grooming may not run this action; null when it may. */
export function groomingRefusal(c: GroomingCheck): string | null {
  const { action } = c;
  if (!isGroomingAction(action))
    return `grooming may only send create_cards, update_card and cancel_card, not ${action.action}`;
  if (c.actionProject !== c.project) return `grooming of ${c.project} acts only on its own project`;
  const room = Math.max(0, c.cap - c.used);
  const reached = capReached(c.project, c.cap, c.used);
  if (action.action === "create_cards") {
    if (action.project !== undefined && action.project !== c.project)
      return `grooming of ${c.project} creates cards only in ${c.project}`;
    if (action.cards.length > room) return `${reached}, so ${action.cards.length} more cannot be created`;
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
    // A near-term card is promoted by the tick (ADR 0073): moving a long-term one there would release it (ADR 0109).
    if (isLongTerm(card) && action.changes.lane !== undefined && action.changes.lane !== card.backlog)
      return `${card.id} is in the long-term backlog: only the user moves it to ${action.changes.lane} (with promote_card or update_card), never grooming (ADR 0109)`;
    if (!narrows(card, action.changes)) return null;
    // A card too large is split by the replan: what must hold for it to run.
    const beside = Object.keys(action.changes).filter((f) => !SPLIT_FIELDS.has(f));
    if (beside.length > 0)
      return `this update narrows ${card.id} (it drops or replaces acceptance criteria or write scope entries), which splits it: send ${beside.join(", ")} in an update_card of its own`;
    if (card.spec)
      return `${card.id} is spec-backed: its write scope and acceptance come from its spec (ADR 0036), so it is narrowed by changing the spec, not the card`;
    if (card.writeScope.length === 0)
      return `${card.id} has no write scope yet: the replan splits a card by its write scope, so it can be narrowed once it has one`;
    if (room < 1) return `${reached}, so ${card.id} cannot be split`;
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
  /** The most cards a split may create: what the cap left when the action was let through. */
  maxNew: number;
  /**
   * Hold the place of the cards the action is about to create on the day they are created (`at`): `count` cards, or
   * without it the ones it still holds a place for. Throws the recorded refusal when that day's cap has no room.
   */
  claim(at: Date, count?: number): void;
  /** Count a card the action created toward the daily cap, on the day it was created. */
  created(card: Card): void;
  /**
   * Whether a card that depended on a split card may be moved to its last piece: only a Ready or backlog card no run
   * holds and nobody else edits. It is then held like the action's own cards.
   */
  moves(dependent: Card): boolean;
  /** Free the cards it holds and what is left of its place under the cap: call it once the action ended, however. */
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

/** The ids a card's split record names as its sibling pieces. */
function siblingIds(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const read = z.object({ siblings: z.array(z.object({ id: z.string() })) }).safeParse(JSON.parse(raw));
    return read.success ? read.data.siblings.map((s) => s.id) : [];
  } catch {
    // The heart wrote it: an unreadable record names no piece, and the pieces are then found by their dependencies.
    return [];
  }
}

/**
 * Settle what grooming actions of a stopped heart left behind (a restart in the middle of a create_cards or a split):
 * the cards such an action made are found on the board, the source of truth, counted toward the cap of the day they
 * were created on and given the undo entry they lack, and the place the action held is freed. Resolves to the cards
 * whose split had been saved, so that the interrupted action is not run a second time.
 */
export async function settleGroomingLeftovers(h: Heart, project: Project): Promise<string[]> {
  const db = h.d.db;
  const slug = project.slug;
  const live = liveOf(h);
  const left = (): Array<[string, Pending]> =>
    Object.entries(readPending(db, slug)).filter(([token]) => !live.has(token));
  if (left().length === 0) return [];
  const cards = await h.backend.listCards(project);
  // Read again after the listing: another settling may have finished meanwhile. Nothing below awaits.
  const splitDone: string[] = [];
  const counted = (c: Card): boolean => groomingCreated(db, slug, createdDay(c, h.now())).includes(c.id);
  for (const [token, p] of left()) {
    const since = Date.parse(p.at) - CLOCK_SKEW_MS;
    const recent = cards.filter((c) => Date.parse(c.createdAt) >= since && !counted(c));
    const made: Card[] = [];
    for (const wanted of p.cards ?? []) {
      const card = recent.find(
        (c) => !made.includes(c) && c.repo === wanted.repo && sameTitle(c.title) === sameTitle(wanted.title),
      );
      if (card) made.push(card);
    }
    if (p.split) {
      const now = db.kvGet(splitKey(slug, p.split.card));
      if (now !== null && now !== p.split.before) {
        // The split was saved: its record names the pieces.
        splitDone.push(p.split.card);
        const before = siblingIds(p.split.before);
        const pieces = siblingIds(now).filter((id) => !before.includes(id));
        made.push(...recent.filter((c) => pieces.includes(c.id)));
      } else {
        // It stopped before: the pieces it made are the new cards chained to the card by dependsOn.
        const chain = new Set([p.split.card]);
        for (let grew = true; grew; ) {
          grew = false;
          for (const c of recent) {
            if (chain.has(c.id) || !c.dependsOn.some((d) => chain.has(d))) continue;
            chain.add(c.id);
            made.push(c);
            grew = true;
          }
        }
      }
    }
    const audited = new Set(
      h.undoLog
        .list(slug)
        .filter((e) => e.action === "create_cards")
        .map((e) => e.card),
    );
    for (const c of made) {
      addCreated(db, slug, createdDay(c, h.now()), c.id);
      if (!audited.has(c.id))
        h.audit(slug, c.id, "create_cards", `${c.id} "${c.title}" (grooming, before boros restarted)`, null);
    }
    const { [token]: _settled, ...rest } = readPending(db, slug);
    writePending(db, slug, rest);
    h.d.log?.warn(
      `grooming of ${slug}: an action boros stopped in had created ${made.length} card(s)${made.length > 0 ? ` (${made.map((c) => c.id).join(", ")})` : ""}: counted toward the daily cap`,
    );
  }
  return splitDone;
}

/**
 * For a grooming action a restart interrupted, before it is run again: settle what it left behind, and resolve to
 * what to tell the session when its split had already been saved (the action is then done), else null.
 */
export async function interruptedGrooming(
  h: Heart,
  origin: string | undefined | null,
  action: HeadAction,
): Promise<string | null> {
  const slug = groomingProject(h.d.db, origin);
  const project = slug ? h.projects.list().find((p) => p.slug === slug) : undefined;
  if (!project) return null;
  const splitDone = await settleGroomingLeftovers(h, project);
  return action.action === "update_card" && splitDone.includes(action.card)
    ? `${action.card} was split by the replan (it had taken effect before boros restarted).`
    : null;
}

/**
 * Judge an action a session sent: null when the session is no grooming session (nothing to check). Otherwise the action
 * is refused (recorded in the project's digest and thrown, so the session hears it as its action's failure) or may run:
 * the pass holds its cards in the heart's `editing` set (no run starts on a held card, and whatever else takes that
 * hold waits its turn) and holds the place of its creations under the cap, until `release`.
 */
export async function guardGrooming(
  h: Heart,
  actionProject: string | null,
  action: HeadAction,
  origin: string | undefined,
): Promise<GroomingPass | null> {
  const slug = groomingProject(h.d.db, origin);
  if (!slug) return null;
  const db = h.d.db;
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
    // What a stopped heart left is counted first: the cap is judged on what the board holds.
    await settleGroomingLeftovers(h, project);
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
    // Nothing awaits from here to the pass: the cap is read and the place under it taken in one step.
    const day = groomingDay(h.now());
    const used = groomingUsed(db, slug, day);
    const cap = h.d.settings.get().loops.dailyCardCap;
    const refuse = (reason: string): Error => new Error(recordGroomingRefusal(h, slug, action, reason));
    const refused = groomingRefusal({
      project: slug,
      actionProject,
      action,
      card,
      running: card !== null && h.running.has(`${slug}/${card.id}`),
      duplicateOf,
      createdToday: groomingCreated(db, slug, day),
      used,
      cap,
    });
    if (refused) throw refuse(refused);
    const split = action.action === "update_card" && card && narrows(card, action.changes) ? card : null;
    // A split's remainder is at most what the cap leaves, and what one replan answers with.
    const maxNew = split ? Math.min(Math.max(0, cap - used), MAX_PIECES - 1) : 0;
    const holding = action.action === "create_cards" ? action.cards.length : maxNew;
    const token = randomUUID();
    const live = liveOf(h);
    const mine = (): Pending | undefined => readPending(db, slug)[token];
    const keep = (p: Pending | null): void => {
      const { [token]: _old, ...rest } = readPending(db, slug);
      writePending(db, slug, p ? { ...rest, [token]: p } : rest);
    };
    if (holding > 0) {
      // Written before any card is created (write-ahead): a heart that stops in between finds it and settles it.
      live.add(token);
      keep({
        day,
        count: holding,
        at: h.now().toISOString(),
        ...(action.action === "create_cards" && {
          cards: action.cards.map((c) => ({ repo: c.repo, title: c.title })),
        }),
        ...(split && { split: { card: split.id, before: db.kvGet(splitKey(slug, split.id)) } }),
      });
    }
    let released = false;
    return {
      project,
      split,
      maxNew,
      claim: (at, count) => {
        const on = groomingDay(Number.isNaN(at.getTime()) ? h.now() : at);
        const now = mine();
        const wanted = count ?? Math.max(1, now?.count ?? 0);
        // Its own place does not count against it on the day it already holds it.
        const others = groomingUsed(db, slug, on) - (now?.day === on ? now.count : 0);
        const limit = h.d.settings.get().loops.dailyCardCap;
        if (others + wanted > limit)
          throw refuse(
            `${capReached(slug, limit, others, on)}, so ${wanted} more cannot be created that day`,
          );
        live.add(token);
        keep({ ...(now ?? { at: h.now().toISOString() }), day: on, count: wanted });
      },
      created: (c) => {
        addCreated(db, slug, createdDay(c, h.now()), c.id);
        const now = mine();
        if (now) keep({ ...now, count: Math.max(0, now.count - 1) });
      },
      moves: (dependent) => {
        const key = `${slug}/${dependent.id}`;
        if (!GROOMABLE.has(dependent.status) || h.running.has(key)) return false;
        if (h.editing.has(key) && !held.includes(key)) return false;
        hold(dependent);
        return true;
      },
      release: () => {
        if (released) return;
        released = true;
        free();
        keep(null);
        live.delete(token);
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

/** What grooming proposes the narrowed card keeps, for the replan session: the update it sent, cut to a sane length. */
function proposal(changes: CardChanges): string {
  const text = JSON.stringify(changes);
  return text.length > 2_000 ? `${text.slice(0, 2_000)}…` : text;
}

/**
 * Split a card grooming found too large with the HEART-114 replan, the one splitting routine (ADR 0104): the card is
 * narrowed in place and its remainder becomes new cards chained to it by dependsOn (in the backlog when the card is),
 * each audited with undo. The replan makes at most the cards the cap leaves, each counted on the day it is created, and
 * moves only the dependents grooming may change. Resolves to what the session is told.
 */
export async function splitForGrooming(
  h: Heart,
  pass: GroomingPass,
  card: Card,
  action: Extract<HeadAction, { action: "update_card" }>,
): Promise<string> {
  const left: string[] = [];
  const r = await h.replan(
    pass.project,
    card,
    `${action.reason} (nightly grooming found ${card.id} too large and proposes that it keeps ${proposal(action.changes)}; the rest becomes the cards after it)`,
    {
      maxPieces: pass.maxNew + 1,
      keepParked: true,
      admit: (newCards, at) => {
        try {
          pass.claim(at, newCards);
          return null;
        } catch (e) {
          return e instanceof Error ? e.message : String(e);
        }
      },
      created: (piece) => pass.created(piece),
      moves: (dependent) => {
        const may = pass.moves(dependent);
        if (!may) left.push(dependent.id);
        return may;
      },
    },
  );
  if (!r.ok) throw new Error(`the replan could not split ${card.id}: ${r.reason}`);
  const rest = r.pieces.filter((p) => p.id !== card.id);
  const stayed =
    left.length > 0
      ? ` ${left.join(", ")} still depend(s) on ${card.id}: grooming changes only Ready and backlog cards.`
      : "";
  return `Split ${card.id} with the replan: it is narrowed in place, and ${rest.map((p) => p.id).join(", ")} follow it (dependsOn).${stayed}`;
}
