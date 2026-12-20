import { type Card, type CardPriority, cardPriority } from "@boros/shared";
import {
  type BudgetPolicy,
  budgetFirst,
  budgetGated,
  budgetLimitReason,
  budgetYieldReason,
  featureSlots,
} from "./budget-policy";
import {
  type ConcurrencyRules,
  conflictWith,
  type Holder,
  region,
  restructured,
  restructureWhy,
  STRICT_RULES,
  scopesMeet,
  within,
} from "./concurrency";
import { dependencyIds, dependencyResolver } from "./dependencies";
import { parseScope, type Scope, scopesOverlap } from "./scope";

export interface SchedulingInput {
  cards: Card[];
  /** Contracts that consumers may rely on, e.g. "contract:auth-api@v1" (see frozenContracts). */
  frozenContracts: Set<string>;
  /** Running cards and the write scopes they lease. */
  leased: Holder[];
  /** Which overlaps block (FIX-87); absent: any overlap does, as before. */
  rules?: ConcurrencyRules;
  /** Scheduling rounds each Ready card has waited for a write scope (see ScopeWaits). */
  waited?: ReadonlyMap<string, number>;
  /**
   * Aged cards whose reservation was released (held more than RESERVATION_MAX_MS, FIX-110): they still go first, but
   * hold no file back.
   */
  released?: ReadonlySet<string>;
  /**
   * What running cards wait for before they can end (a card parked for a fix, a card waiting for main to be green):
   * a reservation that waits for one of them while it holds back what that one waits for is a cycle (FIX-110).
   */
  waitsOn?: ReadonlyMap<string, readonly string[]>;
  /** Cards approved and waiting in the merge queue: a card depending on one of them may start from its branch. */
  queued?: ReadonlySet<string>;
  /**
   * Files each card's branch was seen to move or delete (card id → paths, HEART-169): they are that card's alone, as
   * the files its text says it moves, splits or deletes.
   */
  restructures?: ReadonlyMap<string, readonly string[]>;
  /**
   * The error budget policy in force (boros#1199): while an SLO is burned, fix cards go first and feature cards yield
   * to them (boros#1399): a feature competes only once no non-feature card can take the slot, and only while fewer
   * than the policy's featureSlots features run. Absent: no policy.
   */
  budget?: BudgetPolicy;
}

/** A reservation held longer than this is released, with a log line (FIX-110). */
export const RESERVATION_MAX_MS = 60 * 60_000;

/** After this many rounds waiting for a file, a card goes ahead of later cards that would take the same file. */
export const AGED_ROUNDS = 2;

/** A running card as the scheduler sees it, from its lease row; `card` when the card is known. */
export function holder(id: string, scopes: Scope[], card?: Card, restructures?: Scope[]): Holder {
  const h: Holder = card ? { id, scopes, card } : { id, scopes };
  return restructures && restructures.length > 0 ? { ...h, restructures } : h;
}

/** The files a card's branch was seen to move or delete, as scopes of its repository. */
function observed(input: SchedulingInput, id: string, repo: string): Scope[] {
  return (input.restructures?.get(id) ?? []).map((p) => parseScope(p, repo));
}

/** A file a Ready card moves, splits or deletes: no other Ready card takes it before that card merges (HEART-169). */
interface Claim {
  by: string;
  region: Scope;
}

/**
 * The files the competing cards move, split or delete, each claimed by the first of them in the order: the others
 * wait for it (a second card restructuring the same file waits too), whatever their place in the order.
 */
function claimsOf(ordered: Holder[], rules: ConcurrencyRules): Claim[] {
  const claims: Claim[] = [];
  for (const h of ordered)
    for (const m of restructured(h)) {
      if (within(m, rules.mergeable)) continue;
      if (claims.some((c) => c.by !== h.id && scopesOverlap(c.region, m))) continue;
      claims.push({ by: h.id, region: m });
    }
  return claims;
}

/**
 * The first claim of another card a card's scope would write, or null. A card that claims files itself waits only for
 * the claims of cards ahead of it in the order (`rank`): two cards that each restructure a file the other writes never
 * wait for each other; the first goes, and the second waits for it.
 */
function claimOn(me: Holder, claims: Claim[], rank: ReadonlyMap<string, number>): Claim | null {
  const claimant = claims.some((c) => c.by === me.id);
  const mine = rank.get(me.id) ?? Number.POSITIVE_INFINITY;
  for (const c of claims) {
    if (c.by === me.id) continue;
    if (claimant && (rank.get(c.by) ?? Number.POSITIVE_INFINITY) > mine) continue;
    if (me.scopes.some((s) => scopesOverlap(s, c.region))) return c;
  }
  return null;
}

export function scopesOf(card: Card): Scope[] {
  return card.writeScope.map((s) => parseScope(s, card.repo));
}

/**
 * A contract lives in the code (OpenAPI, shared types…). It is frozen once the card that produces it is done, or
 * when no open card produces it (it already exists). Consumers wait for it; then both sides may run in parallel.
 */
export function frozenContracts(cards: Card[]): Set<string> {
  const pending = new Set(
    cards.filter((c) => c.status !== "done" && c.status !== "cancelled").flatMap((c) => c.produces),
  );
  return new Set(cards.flatMap((c) => c.consumes).filter((id) => !pending.has(id)));
}

/**
 * What a card waits for: each dependency that is not done, each consumed contract that is not frozen. A single
 * dependency waiting in the merge queue (`queued`, FIX-57) does not hold it: the card starts from that card's branch.
 */
export function blockers(
  card: Card,
  byId: Map<string, Card>,
  frozen: Set<string>,
  queued: ReadonlySet<string> = new Set(),
): string[] {
  // `#12`, `repo#12` and old ids name the same card (HEART-141); one naming no card holds it, with why.
  const resolve = dependencyResolver(byId);
  const open = card.dependsOn
    .map((ref) => {
      const found = resolve(ref);
      return found.ok
        ? { id: found.card.id, status: found.card.status as string, shown: found.card.id }
        : { id: ref, status: found.kind === "ambiguous" ? found.reason : "no such card", shown: ref };
    })
    .filter((d, i, all) => d.status !== "done" && all.findIndex((o) => o.id === d.id) === i);
  const fromQueue = open.length === 1 && open[0] !== undefined && queued.has(open[0].id);
  const deps = (fromQueue ? [] : open).map((d) => `${d.shown} (${d.status})`);
  const contracts = card.consumes
    .filter((c) => !frozen.has(c))
    .map((c) => `contract ${c} (produced by an unfinished card)`);
  return [...deps, ...contracts];
}

/** A card is ready when its status is ready and nothing blocks it: every dependency done, every contract frozen. */
export function isReady(
  card: Card,
  byId: Map<string, Card>,
  frozen: Set<string>,
  queued?: ReadonlySet<string>,
): boolean {
  return card.status === "ready" && blockers(card, byId, frozen, queued).length === 0;
}

/** How many open cards depend on this one, directly or transitively (the critical path weight). */
export function unblockCount(card: Card, cards: Card[]): number {
  const resolve = dependencyResolver(cards);
  const dependents = new Map<string, string[]>();
  for (const c of cards) {
    if (c.status === "done" || c.status === "cancelled") continue;
    for (const d of dependencyIds(resolve, c)) dependents.set(d, [...(dependents.get(d) ?? []), c.id]);
  }
  const seen = new Set<string>();
  const stack = [...(dependents.get(card.id) ?? [])];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(dependents.get(id) ?? []));
  }
  return seen.size;
}

function versionKey(v: string): number[] {
  return v
    .replace(/^v/, "")
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
}

function compareVersions(a: string, b: string): number {
  const x = versionKey(a);
  const y = versionKey(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Priority levels, most urgent first: a lower index goes first. */
const LEVEL: Record<CardPriority, number> = { critical: 0, high: 1, normal: 2, low: 3 };

/** A card's rank for sorting: ranked cards (lower rank first) before unranked ones. */
function rankKey(card: Card): number {
  return card.rank ?? Number.POSITIVE_INFINITY;
}

/**
 * Among critical cards only, a fix goes before the other types: it repairs a bug while the others add work (FIX-111).
 * Below critical, the type does not matter.
 */
function fixFirst(card: Card): number {
  return cardPriority(card) === "critical" && card.type === "fix" ? 0 : 1;
}

/**
 * Selection order (ADR 0070, superseding ADR 0052's ordering): under a burned error budget (`budget`, boros#1199), a
 * fix before any other card and a feature after every other type (boros#1399); then priority level (critical → high → normal → low) →
 * rank (ranked before unranked, lower first) → among critical cards, a fix first → critical path (cards it unblocks)
 * → lowest version → oldest. planBatch still lets a card that waited for its files more than AGED_ROUNDS go ahead
 * (FIX-99).
 */
export function orderReady(ready: Card[], all: Card[], budget?: BudgetPolicy): Card[] {
  const weight = new Map(ready.map((c) => [c.id, unblockCount(c, all)]));
  return [...ready].sort((a, b) => {
    const first = budgetFirst(a, budget) - budgetFirst(b, budget);
    if (first !== 0) return first;
    const level = LEVEL[cardPriority(a)] - LEVEL[cardPriority(b)];
    if (level !== 0) return level;
    const ra = rankKey(a);
    const rb = rankKey(b);
    if (ra !== rb) return ra < rb ? -1 : 1;
    const fix = fixFirst(a) - fixFirst(b);
    if (fix !== 0) return fix;
    const path = (weight.get(b.id) ?? 0) - (weight.get(a.id) ?? 0);
    if (path !== 0) return path;
    const ver = compareVersions(a.version, b.version);
    if (ver !== 0) return ver;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

/** Ready cards in selection order. */
export function readyQueue(input: SchedulingInput): Card[] {
  const byId = new Map(input.cards.map((c) => [c.id, c]));
  const ready = input.cards.filter((c) => isReady(c, byId, input.frozenContracts, input.queued));
  return orderReady(ready, input.cards, input.budget);
}

/**
 * The order planBatch considers the Ready cards passing `filter` in: cards whose start is in flight (they hold a
 * lease), then cards that waited for their files more than AGED_ROUNDS rounds (FIX-99), then the rest; each group in
 * orderReady's order.
 */
export function selectionOrder(input: SchedulingInput, filter: (c: Card) => boolean = () => true): Card[] {
  const queue = readyQueue(input).filter(filter);
  const competing = new Set(queue.map((c) => c.id));
  const leasedHere = new Set(input.leased.filter((h) => competing.has(h.id)).map((h) => h.id));
  const waited = input.waited ?? new Map<string, number>();
  const starting = (c: Card) => leasedHere.has(c.id);
  const aged = (c: Card) => (waited.get(c.id) ?? 0) > AGED_ROUNDS;
  return [
    ...queue.filter(starting),
    ...queue.filter((c) => !starting(c) && aged(c)),
    ...queue.filter((c) => !starting(c) && !aged(c)),
  ];
}

export interface BatchPlan {
  picked: Card[];
  /** Ready cards (passing the filter) that wait for a write scope, with why. */
  waiting: Map<string, string>;
  /** For each waiting card, the cards whose end (a running card) or start (an aged card ahead) frees it. */
  blockedBy: Map<string, string[]>;
  /** Cards that wait because files they would write are reserved for an aged card (FIX-99), with the reservation. */
  reserved: Map<string, Reservation>;
  /** The aged cards holding a reservation in this plan. */
  reserving: Set<string>;
  /**
   * Reservations ignored because they formed a cycle: `card` was let past `by`'s reservation, since `until` (what
   * `by` waits for) waits on `card` itself (FIX-110).
   */
  broken: Array<{ by: string; card: string; until: string }>;
  /**
   * Features the error budget holds in this plan (boros#1399), with why: a startable non-feature card takes the slot
   * (`yield`), or slo.burnFeatureSlots features already run (`limit`). They compete for nothing: no file, no wait.
   */
  budgetHeld: Map<string, BudgetHeld>;
  /** Features the error budget gates that this plan picks within the limit (boros#1399). */
  budgetRan: string[];
}

/** Why the error budget holds a feature in a plan (boros#1399). */
export interface BudgetHeld {
  kind: "yield" | "limit";
  why: string;
}

/** Files held for an aged card that waits for them: no later card takes them until it starts (FIX-99). */
export interface Reservation {
  /** The aged card the files are held for. */
  by: string;
  region: Scope;
  /** The card (or cards, "A-1 or B-1") whose end frees what `by` waits for; null when `by` may start now. */
  until: string | null;
  /** Rounds `by` has waited. */
  rounds: number;
}

/** Why a card waits for a reservation, as the status, rattle and bite show it. */
export function reservationReason(r: Reservation, glob: string = r.region.glob): string {
  const until = r.until === null ? ", which starts first" : ` until ${r.until} ends`;
  return `${glob} is reserved for ${r.by}${until} (${r.by} waited ${r.rounds} rounds)`;
}

/** Which cards a batch may pick (see planBatch); every card passing the filter still holds back the files it waits for. */
export type Want = (c: Card) => boolean;

/**
 * Plan which cards start now: in queue order, a card starts when its write scope can be shared with the running cards
 * and those already picked under the rules (FIX-87). A card that waited more than AGED_ROUNDS rounds goes first, and
 * while it still cannot start, its whole write scope (but the files a merge always resolves) is reserved for it: no
 * later card takes any of those files until it starts, so cards that keep taking its other files cannot starve it
 * (FIX-99). A reservation only holds back cards after its card in the order, so two aged cards that overlap start one
 * after the other, never waiting on each other. An aged card holds a reservation only while it could start once the
 * files it waits for are free (HEART-160): it is next for all its files and waits only for running cards. An aged card
 * that waits behind another one's reservation holds nothing, so smaller cards take its other files meanwhile.
 *
 * `filter` says which Ready cards compete (they all reserve, in order); `want` which of them may be picked. A path that
 * starts one given card passes the project's filter and that card as `want`, so it respects the reservations of the
 * cards ahead of it.
 *
 * Under a burned error budget (`input.budget`, boros#1199), features yield to fixes (boros#1399): the features the
 * policy gates are planned after every other card, and one competes only when no non-feature card that could start
 * takes the slot it would need (one left unpicked, or one picked into the last slot) and fewer than the policy's
 * featureSlots gated features run (leases) or are picked. A
 * held feature competes for nothing: it reserves no file and never enters `waiting` (budgetHeld says why). A feature
 * a restart resumes is ungated only for the plan that resumes it (`budget.requestedCard`); once it runs, its lease
 * counts against featureSlots like any running feature unless it holds a budget pass (ADR 0114).
 *
 * The lease of a card competing in this plan (a Ready card whose start is still in flight, or a lease kept over a
 * restart) is no writer for the other leased cards (FIX-190): such cards go first, in order, and each one holds its
 * files against them only once it could take them next to the cards ahead of it, so two waiting cards with leases on a
 * shared file never count each other as writers and wait for each other. Against every card without a lease, each
 * lease still counts, whether its card waits or not: a start in flight (a main fix launches whatever the write scopes)
 * keeps the shared-file limit.
 */
export function planBatch(
  input: SchedulingInput,
  slots: number,
  filter: (c: Card) => boolean = () => true,
  want: Want = () => true,
): BatchPlan {
  const rules = input.rules ?? STRICT_RULES;
  const waited = input.waited ?? new Map<string, number>();
  const picked: Card[] = [];
  const waiting = new Map<string, string>();
  const blockedBy = new Map<string, string[]>();
  const reserved = new Map<string, Reservation>();
  const held: Reservation[] = [];
  // Features the error budget gates come after every other card: they yield to them (boros#1399).
  const budget = input.budget;
  const gated = (c: Card) => budgetGated(c, budget);
  const all = selectionOrder(input, filter);
  const ordered = [...all.filter((c) => !gated(c)), ...all.filter(gated)];
  const budgetHeld = new Map<string, BudgetHeld>();
  const budgetRan: string[] = [];
  // Gated features running now: their leases, but those of Ready cards whose start is still in flight, counted below.
  const runningFeatures = input.leased.filter(
    (h) => h.card !== undefined && h.card.status !== "ready" && gated(h.card),
  ).length;
  let featuresStarting = 0;
  // Non-feature cards that could start in this plan: one left unpicked (no slot left, or another card is wanted)
  // takes the slot a gated feature would need, and so does one picked into the last free slot.
  let nonFeatureLeft = false;
  let nonFeaturePicked = false;
  const competing = new Set(ordered.map((c) => c.id));
  const leasedHere = new Set(input.leased.filter((h) => competing.has(h.id)).map((h) => h.id));
  const byId = new Map(ordered.map((c) => [c.id, c]));
  const seen = (h: Holder) => {
    const repo = h.card?.repo ?? byId.get(h.id)?.repo ?? h.scopes[0]?.repo ?? "";
    const more = observed(input, h.id, repo);
    return more.length > 0 ? { ...h, restructures: [...(h.restructures ?? []), ...more] } : h;
  };
  const holders: Holder[] = input.leased.filter((h) => !competing.has(h.id)).map(seen);
  const mine = new Map(
    ordered.map((c) => [c.id, holder(c.id, scopesOf(c), c, observed(input, c.id, c.repo))]),
  );
  // A gated feature claims no file: it may never start under the budget, and a fix must not wait for it.
  const claims = claimsOf(
    [...mine.values()].filter((h) => h.card === undefined || !gated(h.card)),
    rules,
  );
  const rank = new Map(ordered.map((c, i) => [c.id, i]));
  const aged = (c: Card) => (waited.get(c.id) ?? 0) > AGED_ROUNDS;
  const starting = (c: Card) => leasedHere.has(c.id);
  // Leases of leased cards that wait in this plan: they still hold their files against the cards without a lease.
  const inFlight: Holder[] = [];
  const released = input.released ?? new Set<string>();
  const reserving = new Set<string>();
  const broken: BatchPlan["broken"] = [];
  const reserve = (card: Card, until: string | null) => {
    // A gated feature reserves nothing: the cards it would hold back are the ones it yields to (boros#1399).
    if (released.has(card.id) || gated(card)) return;
    reserving.add(card.id);
    const rounds = waited.get(card.id) ?? 0;
    for (const scope of scopesOf(card))
      if (!within(scope, rules.mergeable)) held.push({ by: card.id, region: scope, until, rounds });
  };
  for (const card of ordered) {
    if (budget && gated(card)) {
      // A gated feature whose start is in flight already runs: it holds its slot and its files.
      if (starting(card)) featuresStarting++;
      else if (nonFeatureLeft || (nonFeaturePicked && picked.length >= slots)) {
        budgetHeld.set(card.id, { kind: "yield", why: budgetYieldReason(budget) });
        continue;
      } else if (runningFeatures + featuresStarting + budgetRan.length >= featureSlots(budget)) {
        budgetHeld.set(card.id, { kind: "limit", why: budgetLimitReason(budget) });
        continue;
      }
    }
    const me = mine.get(card.id) ?? holder(card.id, scopesOf(card), card);
    const conflict = conflictWith(me, starting(card) ? holders : [...holders, ...inFlight], rules);
    let behind = reservationOn(me, held, rules);
    // A reservation waiting on a card that waits on this one never clears: the cycle is broken, this card goes.
    const until = behind?.reservation.until;
    if (behind && until && waitsFor(until.split(" or "), card.id, input.waitsOn)) {
      broken.push({ by: behind.reservation.by, card: card.id, until });
      behind = null;
    }
    if (behind) reserved.set(card.id, behind.reservation);
    // A start in flight already holds its files: only cards without a lease wait for a claim (HEART-169).
    const claim = starting(card) || behind ? null : claimOn(me, claims, rank);
    const why =
      conflict?.reason ??
      (behind ? reservationReason(behind.reservation, behind.glob) : null) ??
      (claim
        ? `it must not share ${claim.region.glob} with ${claim.by}: ${restructureWhy(claim.by, claim.region.glob)}`
        : null);
    // What frees the card: the running card it conflicts with, the aged card ahead of it starting and ending, or the
    // card that restructures its file.
    const freedBy = conflict?.until ?? behind?.reservation.by ?? claim?.by;
    if (why !== null && freedBy !== undefined) {
      waiting.set(card.id, why);
      blockedBy.set(card.id, freedBy.split(" or "));
      // It holds its files only while it could start once what it waits for is free: next for every one of its files,
      // waiting only for running cards. Behind another card's reservation, it holds none, and smaller cards take them.
      if (aged(card) && !behind && !claim) reserve(card, freedBy);
      if (starting(card)) inFlight.push(me);
      continue;
    }
    const nonFeature = card.type !== "feat" && !starting(card);
    if (!want(card) || picked.length >= slots) {
      if (nonFeature) nonFeatureLeft = true;
      // It could start but is not picked here: its files still wait for it, not for a card behind it.
      if (aged(card)) reserve(card, null);
      // A card whose start is in flight keeps the files its lease holds.
      if (starting(card)) holders.push(me);
      continue;
    }
    picked.push(card);
    holders.push(me);
    if (nonFeature) nonFeaturePicked = true;
    if (gated(card) && !starting(card)) budgetRan.push(card.id);
  }
  return { picked, waiting, blockedBy, reserved, reserving, broken, budgetHeld, budgetRan };
}

/** Whether any of `from` waits, directly or through the cards it waits for, on `target`. */
function waitsFor(
  from: readonly string[],
  target: string,
  waitsOn: ReadonlyMap<string, readonly string[]> | undefined,
): boolean {
  if (!waitsOn) return false;
  const seen = new Set<string>();
  const stack = [...from];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    const next = waitsOn.get(id) ?? [];
    if (next.includes(target)) return true;
    stack.push(...next);
  }
  return false;
}

/** The first reservation of another card that a card's scope would take, with the file they share. */
function reservationOn(
  me: Holder,
  held: Reservation[],
  rules: ConcurrencyRules,
): { reservation: Reservation; glob: string } | null {
  for (const h of held) {
    if (h.by === me.id) continue;
    for (const s of me.scopes) {
      if (!scopesMeet(s, h.region, rules)) continue;
      const shared = region(s, h.region);
      if (!within(shared, rules.mergeable)) return { reservation: h, glob: shared.glob };
    }
  }
  return null;
}

/**
 * Pick up to `slots` cards that can start now (see planBatch). With the strict rules (the default) these are
 * mutually independent: no two write scopes overlap.
 */
export function pickBatch(
  input: SchedulingInput,
  slots: number,
  filter: (c: Card) => boolean = () => true,
  want: Want = () => true,
): Card[] {
  return planBatch(input, slots, filter, want).picked;
}
