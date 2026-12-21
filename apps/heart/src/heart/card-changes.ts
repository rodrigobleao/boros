import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  Card,
  type CardStatus,
  type EditCardRequest,
  fileSafeCardRef,
  type Project,
  withPriorityChange,
} from "@boros/shared";
import type { Heart } from "../heart";
import {
  type Candidate,
  type Match,
  ProblemMatcher,
  sameProblem,
  type Tracked,
  trackedCard,
  trackedItem,
} from "../pipeline/duplicates";
import { findingOfKey } from "../pipeline/recovery";
import { type ReplanDeps, type ReplanResult, readSplit, replanCard } from "../pipeline/replan";
import type { RetryFrom } from "../pipeline/runner";
import { scopeMatcher } from "../pipeline/write-request";
import { explicitEntries, impliedRules, withImpliedScope } from "../scheduler/implied-scope";
import { unknownContracts } from "../scheduler/preflight";
import { effectiveRisk } from "../scheduler/risk";
import { capReason, cardOverCap, globFiles } from "../scheduler/scope-cap";
import type { ScopeHistory } from "../scheduler/scope-refresh";
import type { HistoryRange } from "../scheduler/scope-refresh-git";
import { ScopeRefresher } from "../scheduler/scope-refresh-service";
import type {
  BacklogNewCard,
  BugBlocks,
  Finding,
  FollowUp,
  HeadAction,
  ReadyNewCard,
} from "../sessions/protocol";
import type { SweepItem } from "../sweep/ledger";
import { type Triage, triageFindings } from "../sweep/triage";
import { EDITABLE, HEART_CARD, RUNS_BY_ITSELF } from "./support";

/** Each heart's scope refresher (FIX-107): kept here so the heart's state is unchanged. */
const refreshers = new WeakMap<Heart, ScopeRefresher>();
/** Each heart's refresh passes running in the background, by project (FIX-117). */
const passes = new WeakMap<Heart, Map<string, Promise<unknown>>>();
/** Each heart's replans under way, by project/card (HEART-114): the card does not start meanwhile. */
const replans = new WeakMap<Heart, Map<string, Promise<ReplanResult>>>();
/** The kv key of a card whose replan failed for its current write scope: it does not start with that scope. */
const REPLAN_FAILED = "replan-failed:";
const replanFailedKey = (project: string, card: string): string => `${REPLAN_FAILED}${project}/${card}`;
/**
 * The kv key of a card whose replan answered one piece for its current write scope (ADR 0117): it cannot be split, so
 * it starts as it is, above scheduler.scopeCap, and is not replanned again for that scope.
 */
const unsplittableKey = (project: string, card: string): string => `replan-whole:${project}/${card}`;
/**
 * Each heart's cards held because their split failed (FIX-1152), by project/card: the write scopes (as JSON) they may
 * not start with. Read from the kv keys once, so the scheduler checks a card without a statement.
 */
const splitHolds = new WeakMap<Heart, Map<string, Set<string>>>();

function splitHoldsOf(heart: Heart): Map<string, Set<string>> {
  let map = splitHolds.get(heart);
  if (!map) {
    map = new Map();
    // A range on the primary key: every key starting with `replan-failed:` (`;` follows `:`).
    const rows = heart.d.db.all<{ key: string; value: string }>(
      "SELECT key, value FROM kv WHERE key >= ? AND key < ?",
      REPLAN_FAILED,
      "replan-failed;",
    );
    for (const { key, value } of rows) map.set(key.slice(REPLAN_FAILED.length), new Set([value]));
    splitHolds.set(heart, map);
  }
  return map;
}

/** A card as the implied write scope rules read it (FIX-229). */
export interface ScopedCard {
  id: string;
  repo: string;
  writeScope: readonly string[];
}

/** The implied write scope (FIX-229) of a project's cards: what each needs, and what scheduler.scopeCap counts. */
export interface ImpliedScope {
  /** The card's write scope with what its entries imply appended (each once). */
  add: (card: ScopedCard) => string[];
  /** The entries of the card's write scope its planner chose: the cap counts only these. */
  countable: (card: ScopedCard) => string[];
}

/**
 * The implied write scope rules of `scheduler.impliedScope` for `project`'s cards (FIX-229): create_cards,
 * promote_card and the replan add what they imply, and the cap never counts it. A rule for new files only (a new heart
 * or runner module's wiring) reads the repository's tracked files.
 */
export function impliedScopeOf(heart: Heart, project: Project): ImpliedScope {
  const rules = impliedRules(heart.d.settings.get().scheduler);
  const files = (repo: string): readonly string[] | null => {
    const path = project.repos.find((r) => r.name === repo)?.path;
    return path ? heart.repoFiles.files(path) : null;
  };
  const ctx = (card: ScopedCard) => ({ card: fileSafeCardRef(card.id), repo: card.repo, files });
  return {
    add: (card) => withImpliedScope(card.writeScope, rules, ctx(card)),
    countable: (card) => explicitEntries(card.writeScope, rules, ctx(card)),
  };
}

/** Hold a card whose split failed for these write scopes: it starts again once its scope changes. */
function holdSplit(
  heart: Heart,
  project: string,
  card: string,
  scopes: ReadonlyArray<readonly string[]>,
): void {
  const holds = splitHoldsOf(heart);
  const key = `${project}/${card}`;
  const held = holds.get(key) ?? new Set<string>();
  for (const scope of scopes) held.add(JSON.stringify(scope));
  holds.set(key, held);
}

/**
 * What a caller that may not do everything a replan does asks of it (nightly grooming, ADR 0104): the replan's own
 * limits, and to be told of each card it creates, as it is created.
 */
export interface ReplanLimits extends Pick<ReplanDeps, "maxPieces" | "moves" | "admit" | "keepParked"> {
  created?: (card: Card) => void;
}

function replansOf(heart: Heart): Map<string, Promise<ReplanResult>> {
  let map = replans.get(heart);
  if (!map) {
    map = new Map();
    replans.set(heart, map);
  }
  return map;
}

/** How a heart reads a repository's default branch, when a test replaces git. */
const histories = new WeakMap<Heart, (repoPath: string, range: HistoryRange) => Promise<ScopeHistory>>();

/** Tests: the heart reads its repositories' default branches with `history` instead of git. */
export function useScopeHistory(
  heart: Heart,
  history: (repoPath: string, range: HistoryRange) => Promise<ScopeHistory>,
): void {
  histories.set(heart, history);
  refreshers.delete(heart);
}

function passesOf(heart: Heart): Map<string, Promise<unknown>> {
  let map = passes.get(heart);
  if (!map) {
    map = new Map();
    passes.set(heart, map);
  }
  return map;
}

/** Statuses of the cards that write files now or may start next: the writers a folder glob is narrowed against. */
const WRITERS: ReadonlySet<CardStatus> = new Set<CardStatus>([
  "ready",
  "in_progress",
  "review",
  "needs_decision",
  "awaiting_approval",
]);

/** The Ready and running cards among `cards` (HEART-160). */
function writersOf(cards: readonly Card[]): Card[] {
  return cards.filter((c) => WRITERS.has(c.status));
}

/** The cards the tick refreshes before it plans: those that may start. */
export const READY_ONLY: ReadonlySet<CardStatus> = new Set<CardStatus>(["ready"]);

/** Changing cards: scope widening, follow-ups, retries, edits, rescue, and the checks head actions share. */
export class HeartCardChanges {
  /**
   * A fang's widening was granted (by the heart, the judge or the user's tap): the card's write scope grows, on its
   * issue and in its lease, so the scheduler counts the new paths, and `comment` (with the fang's justification) is
   * posted on the issue.
   */
  async widenScope(
    this: Heart,
    project: Project,
    card: Card,
    paths: string[],
    comment: string,
  ): Promise<Card> {
    // The runner's copy keeps the status the card started with; the issue must keep the one it has now.
    const row = this.d.db.get<{ status: CardStatus }>(
      "SELECT status FROM cards WHERE project = ? AND id = ?",
      project.slug,
      card.id,
    );
    const updated = Card.parse({
      ...card,
      status: row?.status ?? card.status,
      writeScope: [...new Set([...card.writeScope, ...paths])],
    });
    await this.backend.updateCard(project, updated);
    this.cacheCard(project.slug, updated);
    await this.backend
      .comment(project, updated, comment)
      .catch((e) =>
        this.d.log?.warn(
          `the widened write scope of ${card.id} could not be posted on its issue: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
    this.hub.publish({ type: "actions.updated" }, project.slug);
    return updated;
  }

  // ---------- write scopes follow the code (FIX-107) ----------

  /** The heart's scope refresher, made on first use. */
  scopeRefresher(this: Heart): ScopeRefresher {
    let refresher = refreshers.get(this);
    if (!refresher) {
      refresher = new ScopeRefresher({
        db: this.d.db,
        current: (project, id) => this.cachedCard(project, id),
        save: async (project, card) => {
          await this.backend.updateCard(project, card);
          this.cacheCard(project.slug, card);
          this.hub.publish(
            { type: "card.updated", project: project.slug, cardId: card.id, status: card.status },
            project.slug,
          );
        },
        comment: (project, card, body) => this.backend.comment(project, card, body),
        audit: (project, card, summary, before) => {
          this.audit(project.slug, card, "update_card", summary, before);
        },
        setStatus: (project, card, status) => this.setCardStatus(project, card, status),
        judge: (ask) => this.judge.judge(ask),
        // Folder narrowings go to the cheap scope role, a few at a time (FIX-234).
        narrow: (ask) => this.judge.narrow(ask),
        narrowLimit: () => this.d.settings.get().scheduler.scopeNarrowings,
        settled: () => this.wake(),
        recordJudged: (project, card, question, answer) =>
          this.decisions.recordJudged(project, card, question, answer),
        note: (project, text) => this.noteForHead(project, text),
        warn: (message) => this.d.log?.warn(message),
        history: histories.get(this),
        files: (repoPath) => this.repoFiles.files(repoPath),
      });
      refreshers.set(this, refresher);
    }
    return refresher;
  }

  /**
   * Bring the write scopes of a project's cards in `statuses` up to date with its default branch, so the scheduler
   * plans from the files as they are now; resolves with the list, refreshed cards replaced. Never throws: a project
   * whose scopes cannot be refreshed is planned from the cards as they are.
   */
  async refreshScopes(
    this: Heart,
    project: Project,
    cards: Card[],
    statuses: ReadonlySet<CardStatus> = READY_ONLY,
  ): Promise<Card[]> {
    const open = cards.filter((c) => !HEART_CARD.test(c.id) && !this.running.has(`${project.slug}/${c.id}`));
    // A pass over every card asks no model to narrow a folder (FIX-234): only a card about to start is (freshScope).
    const refreshed = await this.scopeRefresher()
      .refreshAll(project, open, statuses, writersOf(cards), { ask: false })
      .catch((e: unknown) => {
        this.problem(e, `refreshing the write scopes of ${project.slug}`);
        return open;
      });
    const byId = new Map(refreshed.map((c) => [c.id, c]));
    return cards.map((c) => byId.get(c.id) ?? c);
  }

  /**
   * Refresh a project's write scopes without waiting for it (FIX-117): reading a long history can take minutes, and
   * the tick must keep its interval meanwhile. It plans from the cards as they are; a refresh that changes a scope
   * saves the card and wakes the loop, so the next tick plans from it, and every card is refreshed again as it starts
   * (freshScope). A project whose pass still runs starts no second one.
   */
  refreshScopesInBackground(
    this: Heart,
    project: Project,
    cards: Card[],
    statuses: ReadonlySet<CardStatus> = READY_ONLY,
  ): void {
    void this.scopePass(project, async () => {
      const refreshed = await this.refreshScopes(project, cards, statuses);
      if (refreshed.some((c, i) => c.writeScope !== cards[i]?.writeScope)) this.wake();
    });
  }

  /**
   * Run `pass` as the project's refresh pass; resolves when it ends, never throws. While one runs, another is skipped,
   * or with `wait` runs after it.
   */
  async scopePass(this: Heart, project: Project, pass: () => Promise<void>, wait = false): Promise<void> {
    const running = passesOf(this);
    for (let busy = running.get(project.slug); busy; busy = running.get(project.slug)) {
      if (!wait) return;
      await busy;
    }
    const run = pass()
      .catch((e: unknown) => this.problem(e, `refreshing the write scopes of ${project.slug}`))
      .finally(() => {
        if (running.get(project.slug) === run) running.delete(project.slug);
      });
    running.set(project.slug, run);
    await run;
  }

  /**
   * A Ready card about to start, its write scope refreshed (its lease follows, see cacheCard); null when the judge must
   * decide its scope first: its lease is released and it starts at a later tick or bite, once decided. A refresh that
   * fails starts the card as it is (principle 1).
   */
  async freshScope(this: Heart, project: Project, card: Card): Promise<Card | null> {
    if (HEART_CARD.test(card.id)) return card;
    const [fresh = card] = await this.scopeRefresher()
      .refreshAll(project, [card], READY_ONLY, writersOf(this.cachedCards(project.slug)))
      .catch((e: unknown) => {
        this.problem(e, `refreshing the write scope of ${card.id} before it starts`);
        return [card];
      });
    // A split's folder it kept provisionally is narrowed now, by its text or by the judge (HEART-114).
    const narrowed = this.scopePending(project.slug, card.id)
      ? fresh
      : await this.scopeRefresher()
          .narrowAtStart(project, fresh)
          .catch((e: unknown) => {
            this.problem(e, `narrowing the write scope of ${card.id} before it starts`);
            return fresh;
          });
    if (this.scopePending(project.slug, card.id)) {
      this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", project.slug, card.id);
      this.noteForHead(
        project.slug,
        `${card.id} waits: boros's judge is deciding its refreshed write scope.`,
      );
      return null;
    }
    // A card above the cap is split before it starts (HEART-114), while it still counts as running: the eat stays
    // busy, and the first piece starts at once with its own scope (its lease follows through cacheCard). The next
    // pieces wait on dependsOn. A card whose split failed never starts above the cap (FIX-1152): it is held
    // (splitHeld) until its write scope changes, and the head is told once.
    const cap = this.d.settings.get().scheduler.scopeCap;
    const failed = this.d.db.kvGet(replanFailedKey(project.slug, card.id));
    // A folder glob counts as the files it matches (HEART-160), but a piece of a split, whose entries the replan
    // already checked against the cap, is never split again for its folders.
    const files = readSplit(this.d.db, project.slug, card.id)
      ? undefined
      : globFiles(narrowed.repo, (repo) => {
          const path = project.repos.find((r) => r.name === repo)?.path;
          return path ? this.repoFiles.files(path) : null;
        });
    // Implied entries (FIX-229) never count: a piece is never split again for the tests and fragments it implies.
    const countable = impliedScopeOf(this, project).countable;
    if (!cardOverCap(narrowed, cap, files, () => countable(narrowed))) return narrowed;
    if (this.d.db.kvGet(unsplittableKey(project.slug, card.id)) === JSON.stringify(narrowed.writeScope))
      return narrowed;
    const hold = (): null => {
      holdSplit(this, project.slug, card.id, [card.writeScope, narrowed.writeScope]);
      this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", project.slug, card.id);
      return null;
    };
    // Its split already failed for this scope: held, and the head was told then.
    if (failed === JSON.stringify(narrowed.writeScope)) return hold();
    const why = capReason(narrowed, cap, files, () => countable(narrowed));
    // A spec-backed card is never replanned: its issue stores no write scope, so every piece would read back with the
    // whole spec phase's scope. It is held like a failed split, and the head is told once to split the phase.
    if (narrowed.spec) {
      this.d.db.kvSet(replanFailedKey(project.slug, card.id), JSON.stringify(narrowed.writeScope));
      this.noteForHead(
        project.slug,
        `${card.id} cannot start: ${why}, and it is backed by a spec, which boros does not split. Split its phase in the spec's tasks.md and re-plan the cards.`,
      );
      return hold();
    }
    this.noteForHead(project.slug, `${card.id} waits: ${why}. A replan session splits it.`);
    const r = await this.replan(project, narrowed, why);
    if (r.ok && r.pieces[0]) return r.pieces[0];
    if (!r.ok && r.unsplittable) {
      // One piece is not a failure (ADR 0117): the card cannot be split smaller, so it starts as it is.
      this.d.db.kvSet(unsplittableKey(project.slug, card.id), JSON.stringify(narrowed.writeScope));
      this.noteForHead(
        project.slug,
        `${card.id} starts above scheduler.scopeCap: its replan found no smaller split, so it runs as one card.`,
      );
      return narrowed;
    }
    this.d.db.kvSet(replanFailedKey(project.slug, card.id), JSON.stringify(narrowed.writeScope));
    this.noteForHead(
      project.slug,
      `${card.id} could not be split (${r.ok ? "no piece" : r.reason}): it does not start while its write scope is above scheduler.scopeCap. Split it with update_card or narrow its write scope.`,
    );
    return hold();
  }

  /**
   * The replan hook (HEART-114): split a Ready card into chained cards under scheduler.scopeCap with the one replan
   * routine (pipeline/replan.ts). The scheduler calls it for a card above the cap; the autopilot (FIX-61) and nightly
   * grooming (HEART-33) call it too. One replan per card at a time: a second call shares the first. The card does not
   * start meanwhile. Never throws: a failure resolves `ok: false` and is reported. A caller with `limits` never shares
   * a replan that runs without them: it is told one is under way.
   */
  replan(
    this: Heart,
    project: Project,
    card: Card,
    reason: string,
    limits?: ReplanLimits,
  ): Promise<ReplanResult> {
    const running = replansOf(this);
    const key = `${project.slug}/${card.id}`;
    const busy = running.get(key);
    if (busy)
      return limits
        ? Promise.resolve({ ok: false, reason: `another replan of ${card.id} is under way` })
        : busy;
    const told = limits?.created;
    const backend: ReplanDeps["backend"] = told
      ? {
          listCards: (...args) => this.backend.listCards(...args),
          updateCard: (...args) => this.backend.updateCard(...args),
          comment: (...args) => this.backend.comment(...args),
          createCard: async (...args) => {
            const saved = await this.backend.createCard(...args);
            told(saved);
            return saved;
          },
        }
      : this.backend;
    const run = replanCard(
      {
        sessions: this.sessions,
        protocol: () => {
          try {
            return readFileSync(join(this.d.paths.brain, "protocols", "replan.md"), "utf8").trim();
          } catch (e) {
            // A brain without the protocol: the session is still told what to do in its prompt.
            this.d.log?.warn(
              `brain/protocols/replan.md cannot be read: ${e instanceof Error ? e.message : String(e)}`,
            );
            return "";
          }
        },
        backend,
        cardIds: this.cardIds,
        ...(limits?.maxPieces !== undefined && { maxPieces: limits.maxPieces }),
        ...(limits?.moves && { moves: limits.moves }),
        ...(limits?.admit && { admit: limits.admit }),
        ...(limits?.keepParked && { keepParked: true }),
        cached: (p, c) => {
          this.cacheCard(p.slug, c);
          this.hub.publish({ type: "card.updated", project: p.slug, cardId: c.id, status: c.status }, p.slug);
        },
        audit: (p, id, action, summary, before) => {
          this.audit(p, id, action, summary, before);
        },
        risk: (c, p) => effectiveRisk(c, p, this.d.settings.get()),
        db: this.d.db,
        now: () => this.now(),
        warn: (message) => this.d.log?.warn(message),
        implied: impliedScopeOf(this, project),
      },
      project,
      card,
      this.d.settings.get().scheduler.scopeCap,
      reason,
    )
      .then((r) => {
        if (r.ok)
          this.noteForHead(
            project.slug,
            `${card.id} was split into ${r.pieces.map((p) => p.id).join(", ")}, chained by dependsOn${r.dependents.length > 0 ? `; ${r.dependents.join(", ")} now wait for ${r.pieces.at(-1)?.id}` : ""}.`,
          );
        return r;
      })
      .catch((e: unknown): ReplanResult => {
        this.problem(e, `replanning ${card.id}`);
        return { ok: false, reason: e instanceof Error ? e.message : String(e) };
      })
      .finally(() => running.delete(key));
    running.set(key, run);
    return run;
  }

  /**
   * Whether a Ready card is held because its split failed for its current write scope (FIX-1152): it does not start
   * above the cap. A changed scope (split by the head, or narrowed) frees it.
   */
  splitHeld(this: Heart, project: string, card: Pick<Card, "id" | "writeScope">): boolean {
    return splitHoldsOf(this).get(`${project}/${card.id}`)?.has(JSON.stringify(card.writeScope)) ?? false;
  }

  /** Whether the judge is deciding a card's write scope, or a replan splits it: it does not start meanwhile. */
  scopePending(this: Heart, project: string, card: string): boolean {
    return (
      (refreshers.get(this)?.pending(project, card) ?? false) ||
      (replans.get(this)?.has(`${project}/${card}`) ?? false)
    );
  }

  // ---------- one problem, one place (HEART-109) ----------

  /** What may already track a problem: the unfinished cards of `cards`, then the sweep ledger's items. */
  trackedProblems(this: Heart, project: Project, cards: Card[]): Tracked[] {
    return [
      ...cards.filter((c) => c.status !== "done" && c.status !== "cancelled").map(trackedCard),
      ...this.sweep.unfinished(project.slug).map(trackedItem),
    ];
  }

  /**
   * File one problem at a time per project: two reports of it never both find nothing and both file it. Match with the
   * judge before taking it, so that what runs inside asks only about what appeared meanwhile.
   */
  filing<T>(this: Heart, project: Project, fn: () => Promise<T>): Promise<T> {
    return this.serialized(`file:${project.slug}`, fn);
  }

  /** The problem is already tracked: the card or sweep item hears who else found it, and nothing is created. */
  async joinProblem(
    this: Heart,
    project: Project,
    tracked: Tracked,
    source: string,
    evidence: string,
  ): Promise<void> {
    const note = `Also found by ${source}: ${evidence}`;
    if (tracked.kind === "sweep") {
      this.sweep.alsoFound(project.slug, tracked.item, note);
      return;
    }
    await this.backend
      .comment(project, tracked.card, note)
      .catch((e) =>
        this.d.log?.warn(
          `${tracked.ref} could not be told that ${source} found it too: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
  }

  /** Link a new card to a related but different problem. */
  async relateCard(this: Heart, project: Project, card: Card, related: Tracked): Promise<void> {
    const issue = related.kind === "card" && related.card.issue ? ` (#${related.card.issue.number})` : "";
    await this.backend
      .comment(project, card, `related: ${related.ref}${issue}`)
      .catch((e) =>
        this.d.log?.warn(
          `${card.id} could not be linked to ${related.ref}: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
  }

  /** Whether a sweep item still waits, so a bug it records can become a card of its own instead. */
  waitingItem(this: Heart, project: Project, tracked: Tracked): boolean {
    if (tracked.kind !== "sweep") return false;
    const status = this.sweep.get(project.slug, tracked.item)?.status;
    return status === "open" || status === "judging";
  }

  // ---------- follow-ups ----------

  /**
   * Problems a fang found outside its card's scope become FIX-N cards, ready to run: one file each, never a
   * duplicate of an unfinished card or sweep item (it joins that one instead, HEART-109), never something the card
   * itself may fix. A plain finding waits for the card that found it. A bug that blocks something (`blocks`) is a
   * critical fix based on the default branch, so it runs at once; one that blocks every card may also take a running
   * card's slot. Resolves with the ids of the cards that track the findings.
   */
  async createFollowUps(
    this: Heart,
    project: Project,
    from: Card,
    findings: FollowUp[],
    sessionId: string,
    blocks: BugBlocks = "none",
  ): Promise<string[]> {
    const ownScope = scopeMatcher(from);
    const candidates = findings.flatMap((f) => {
      const path = f.path.replace(/^\.\//, "");
      const plain =
        !path.startsWith("/") && !path.split("/").some((s) => s === ".." || s === "" || s === ".git");
      if (!plain || /[\\*?[\]{}]/.test(path)) return [];
      if (ownScope(path)) return []; // the fang may fix it within its own card
      return [{ ...f, path }];
    });
    const matcher = new ProblemMatcher(this.judge);
    const match = async (f: FollowUp, tracked: Tracked[]): Promise<Match> => {
      // The fang's own judgement first: it read the code.
      const judged = tracked.find((t) => t.kind === "card" && t.ref === f.duplicateOf);
      if (judged) return { same: judged };
      const candidate: Candidate = { title: f.title, paths: [f.path], evidence: f.detail };
      // The finding is outside the finding card's scope, so only a clear repeat of it counts against that card.
      const found = await matcher.match(
        project,
        candidate,
        tracked.filter((t) => t.ref !== from.id),
      );
      const own = tracked.find((t) => t.ref === from.id);
      if (!found.same && own && sameProblem(f, { title: from.title, writeScope: from.writeScope }))
        return { same: own };
      return found;
    };
    // Matched and triaged before filing: the judge may take a while, and other problems must not wait for it.
    const before = this.trackedProblems(project, await this.backend.listCards(project));
    const fresh: FollowUp[] = [];
    for (const f of candidates) if (!(await match(f, before)).same) fresh.push(f);
    // Small findings (docs drift, cleanups) go to the sweep ledger instead of a card (HEART-108).
    const triage = new Map(
      (await this.triageFollowUps(project, from, fresh, blocks)).map((t, i) => [fresh[i], t] as const),
    );
    return this.filing(project, () =>
      this.fileFindings(project, from, candidates, sessionId, blocks, match, triage),
    );
  }

  /** The filing half of createFollowUps: join, sweep or create each finding. */
  async fileFindings(
    this: Heart,
    project: Project,
    from: Card,
    candidates: FollowUp[],
    sessionId: string,
    blocks: BugBlocks,
    match: (f: FollowUp, tracked: Tracked[]) => Promise<Match>,
    triage: Map<FollowUp | undefined, Triage>,
  ): Promise<string[]> {
    const blocker = blocks !== "none";
    const tracking: string[] = [];
    const track = (card: Card) => {
      if (!tracking.includes(card.id)) tracking.push(card.id);
      if (blocks === "everything")
        this.urgent.set(`${project.slug}/${card.id}`, `${project.slug}/${from.id}`);
    };
    const all = await this.backend.listCards(project);
    const tracked = this.trackedProblems(project, all);
    const created: string[] = [];
    const swept: string[] = [];
    const joined: string[] = [];
    for (const f of candidates) {
      const path = f.path;
      const evidence = `${f.title} (${path}): ${f.detail}`;
      const { same, related } = await match(f, tracked);
      // A bug a sweep item records does not wait for a sweep: it becomes a card, and the item ends.
      const promote = same !== undefined && (blocker || f.kind === "bug") && this.waitingItem(project, same);
      // A blocker parks the card that found it until the card tracking it ends: only a card that runs by itself may
      // track it. One in the backlog (maybe without scope or criteria) or blocked would leave the finder parked.
      const stalls = blocker && same?.kind === "card" && !RUNS_BY_ITSELF.has(same.card.status);
      if (same && !stalls && !promote) {
        await this.joinProblem(project, same, from.id, evidence);
        if (same.ref === from.id) continue;
        joined.push(`${f.title} (${path}): joined ${same.ref}`);
        if (same.kind === "card")
          track(blocker ? await this.makeCritical(project, same.card, from) : same.card);
        continue;
      }
      const t = triage.get(f);
      if (!same && t?.route === "sweep") {
        const item = this.sweepFinding(project, from, f, t, related);
        tracked.push(trackedItem(item));
        swept.push(
          `${item.title} (${item.path}): ${t.decidedBy === "judge" ? "the judge" : "rule"}, ${t.reason}${related ? ` (related: ${related.ref})` : ""}`,
        );
        continue;
      }
      const [id = ""] = this.cardIds.assign(
        project.slug,
        all.map((c) => c.id),
        ["FIX-?"],
      );
      const draft: Card = {
        id,
        title: f.title,
        project: project.slug,
        repo: from.repo,
        type: "fix",
        risk: "low",
        status: "ready",
        version: from.version,
        priorityCritical: blocker,
        skills: [],
        // A plain finding is about the code as the finding card left it: run after that card is merged. A blocker
        // is fixed on the default branch, while the card that found it waits.
        dependsOn: blocker ? [] : [from.id],
        consumes: [],
        produces: [],
        writeScope: [path],
        tokenBudget: 100_000,
        acceptance: [f.detail, `Only ${path} changes.`, "The project's checks pass."],
        references: [],
        createdAt: this.now().toISOString(),
      };
      const card = await this.backend.createCard(project, {
        ...draft,
        risk: effectiveRisk(draft, project.slug, this.d.settings.get()),
        // The card is its issue (boros#850): its title carries no `<ID> ` prefix.
        issueIdentity: true,
      });
      await this.backend.comment(project, card, `### Found by ${from.id}\n\n${f.detail}`).catch(() => {});
      if (same?.kind === "card" && stalls)
        await this.backend
          .comment(
            project,
            same.card,
            `### Also found by ${from.id}, as a blocker\n\n${evidence}\n\nThis card is ${same.card.status}, so the critical fix ${card.id} was filed for it.`,
          )
          .catch(() => {});
      if (same?.kind === "sweep")
        this.sweep.close(project.slug, same.item, "promoted", `${card.id} fixes it`);
      // A fang that later says its card waits for this one turns the two around (FIX-218).
      if (!blocker) this.d.db.kvSet(findingOfKey(project.slug, card.id), from.id);
      const link = same ?? related;
      if (link) await this.relateCard(project, card, link);
      tracked.push(trackedCard(card));
      created.push(`${card.id} ${card.title} (${path})${link ? ` (related: ${link.ref})` : ""}`);
      track(card);
    }
    if (joined.length > 0)
      this.sessionMessage(
        project.slug,
        sessionId,
        `Already tracked, so nothing new was created:\n${joined.map((c) => `- ${c}`).join("\n")}`,
      );
    if (swept.length > 0) {
      const list = swept.map((c) => `- ${c}`).join("\n");
      await this.backend
        .comment(project, from, `### Recorded in the sweep ledger (no card)\n\n${list}`)
        .catch(() => {});
      this.sessionMessage(
        project.slug,
        sessionId,
        `Recorded in the sweep ledger instead of a card (small findings, fixed later together):\n${list}`,
      );
    }
    if (created.length === 0) return tracking;
    const list = created.map((c) => `- ${c}`).join("\n");
    await this.backend.comment(project, from, `### Follow-up cards\n\n${list}`).catch(() => {});
    this.sessionMessage(
      project.slug,
      sessionId,
      `Created follow-up card(s) for what you found outside your scope:\n${list}`,
    );
    this.noteForHead(
      project.slug,
      `${from.id}'s fang found problems outside its scope; created: ${created.join("; ")}.`,
    );
    this.notify(
      "card.handoff",
      `${created.length} follow-up card(s) from ${from.id}`,
      created.join("; ").slice(0, 200),
      `/p/${project.slug}/board`,
    );
    // A blocker starts when the card that found it parks and frees its slot (slotFreed), not before.
    return tracking;
  }

  /**
   * Where each finding goes (HEART-108): a card, or the sweep ledger, by rule or by the judge. Never throws: a
   * triage that fails files every finding as a card.
   */
  async triageFollowUps(
    this: Heart,
    project: Project,
    from: Card,
    findings: Finding[],
    blocks: BugBlocks,
  ): Promise<Triage[]> {
    if (findings.length === 0) return [];
    try {
      return await triageFindings(findings, {
        project,
        card: from,
        blocks,
        settings: this.d.settings.get().sweep,
        openItems: this.sweep.openCount(project.slug),
        judge: this.judge,
      });
    } catch (e) {
      this.problem(e, `triaging ${from.id}'s findings`);
      return findings.map(() => ({
        route: "card",
        decidedBy: "rule",
        reason: "triage failed",
        kind: "unknown",
      }));
    }
  }

  /** Record a swept finding in the ledger, with its link to a related problem. */
  sweepFinding(
    this: Heart,
    project: Project,
    from: Card,
    f: Finding,
    t: Triage,
    related?: Tracked,
  ): SweepItem {
    const detail = related ? `${f.detail}\n\nrelated: ${related.ref}` : f.detail;
    return this.sweep.add(project.slug, from.id, { ...f, detail }, t);
  }

  /**
   * An open card that repeats a blocking bug becomes a critical fix, and stops waiting for the card that found it
   * (which now waits for it).
   */
  async makeCritical(this: Heart, project: Project, card: Card, from: Card): Promise<Card> {
    if (card.priorityCritical && !card.dependsOn.includes(from.id)) return card;
    const updated: Card = {
      ...card,
      priorityCritical: true,
      dependsOn: card.dependsOn.filter((id) => id !== from.id),
    };
    try {
      await this.backend.updateCard(project, updated);
      return updated;
    } catch (e) {
      this.problem(e, `making ${card.id} critical`);
      return card;
    }
  }

  // ---------- retry ----------

  /**
   * Put a blocked card back in Ready; its next run continues on its existing branch and pull request, or, with
   * `from: "scratch"`, closes that pull request with a comment and starts a new branch.
   */
  async retryCard(
    this: Heart,
    projectSlug: string,
    cardId: string,
    reason: string,
    from: RetryFrom = "branch",
  ) {
    const project = this.projects.get(projectSlug);
    const card = await this.findCard(project, cardId);
    if (card.status !== "blocked")
      throw new Error(`${cardId} is ${card.status}, not blocked: only blocked cards can be retried`);
    if (HEART_CARD.test(card.id))
      throw new Error(`${cardId} is run by the heart, not by a fang: it cannot be retried`);
    // The user's retry replaces any automatic one, and its cause counts from zero again (ADR 0040).
    this.recovery.drop(project.slug, card.id);
    const retry = await this.runner.prepareRetry(project, card, reason, from);
    await this.setCardStatus(project, card, "ready");
    return retry;
  }

  // ---------- edits by the user ----------

  /** The user edits a card nobody is working on: a backlog or Ready one, named by its id or any reference (boros#891). */
  async editCard(this: Heart, projectSlug: string, ref: string, changes: EditCardRequest): Promise<void> {
    const project = this.projects.get(projectSlug);
    const cardId = await this.cardRefId(project.slug, ref);
    const key = `${project.slug}/${cardId}`;
    if (this.editing.has(key)) throw new Error(`another edit of ${cardId} is being saved: try again`);
    this.editing.add(key);
    try {
      const card = (await this.cards(project)).find((c) => c.id === cardId);
      if (!card) throw new Error(`${project.slug} has no card ${cardId}`);
      if (card.status !== "backlog" && card.status !== "ready")
        throw new Error(`${cardId} is ${card.status}: only backlog and Ready cards can be edited`);
      // Checked after the read: a card launched just before this edit may still read as Ready.
      if (this.running.has(key)) throw new Error(`${cardId} is running: it can no longer be edited`);
      const fields = Object.entries(changes)
        .filter(([, value]) => value !== undefined)
        .map(([field]) => field);
      const allowed: readonly string[] = EDITABLE[card.status];
      const refused = fields.filter((f) => !allowed.includes(f));
      if (refused.length > 0)
        throw new Error(
          `${refused.join(", ")} cannot be edited on a ${card.status} card (editable: ${allowed.join(", ")})`,
        );
      const { lane, priority, rank, priorityCritical, ...rest } = changes;
      const updated = withPriorityChange(
        Card.parse({ ...card, ...rest, ...(lane ? { backlog: lane } : {}) }),
        {
          priority,
          rank,
          priorityCritical,
        },
      );
      await this.backend.updateCard(project, updated);
      this.cacheCard(project.slug, updated);
      const changed = fields.join(", ");
      // The edit is saved: a failed comment is reported, not turned into a failed edit.
      await this.backend
        .comment(project, updated, `edited by the user: ${changed}`)
        .catch((e) => this.problem(e, `commenting on ${cardId}'s edit`));
      // The user's own action, shown by the board at once: the head hears it with its next turn, the chat stays
      // free of the echo (boros#1600).
      quietNote(this, project.slug, `The user edited ${cardId}: ${changed}.`);
      this.hub.publish(
        { type: "card.updated", project: project.slug, cardId, status: updated.status },
        project.slug,
      );
    } finally {
      this.editing.delete(key);
    }
  }

  // ---------- rescue (ADR 0014) ----------

  async startRescue(this: Heart, projectSlug: string, goal: string) {
    const r = await this.rescue.start(this.projects.get(projectSlug), goal).catch((e: unknown) => {
      this.d.log?.warn(
        `rescue in ${projectSlug} failed to start: ${e instanceof Error ? e.message : String(e)}`,
      );
      throw e;
    });
    this.notify(
      "head.question",
      `${r.card.id} started`,
      goal.slice(0, 200),
      `/p/${projectSlug}/fang/${r.sessionId}`,
    );
    return r;
  }

  async shipRescue(this: Heart, projectSlug: string) {
    return this.rescue.ship(this.projects.get(projectSlug));
  }

  async abortRescue(this: Heart, projectSlug: string) {
    await this.rescue.abort(this.projects.get(projectSlug));
  }

  /** A warning when a card action names cards the project does not have (a head may believe stale facts). */
  unknownCards(
    this: Heart,
    projectSlug: string | null,
    action: HeadAction,
    justCreated: string[] = [],
  ): string {
    if (!projectSlug) return "";
    const text = JSON.stringify(action);
    // The ids a create_cards is about to make are not cards yet; the others are those of its target project.
    const creating = action.action === "create_cards" ? action.cards.map((c) => c.id) : [];
    const target = action.action === "create_cards" ? (action.project ?? projectSlug) : projectSlug;
    const named = new Set(text.match(/\b[A-Z][A-Z0-9]*-\d+\b/g) ?? []);
    const known = new Set([
      ...this.d.db.all<{ id: string }>("SELECT id FROM cards WHERE project = ?", target).map((r) => r.id),
      ...creating,
      ...justCreated,
    ]);
    // An old id a card still answers to is no unknown card (ADR 0035).
    const unknown = [...named].filter((id) => !known.has(id) && !this.cachedCard(target, id));
    return unknown.length === 0
      ? ""
      : `\n⚠ Not cards of this project: ${unknown.join(", ")}. The head may be wrong.`;
  }

  /** A card as the head asked for it: complete and ready, or a backlog reminder with defaults to fill later. */
  newCard(this: Heart, project: string, c: BacklogNewCard | ReadyNewCard): Card {
    const createdAt = this.now().toISOString();
    if ("backlog" in c)
      return {
        ...c,
        project,
        status: "backlog",
        createdAt,
        risk: "low",
        version: "v1",
        ...withPriorityChange({ priorityCritical: false }, { priority: c.priority, rank: c.rank }),
        skills: [],
        dependsOn: [],
        consumes: [],
        produces: [],
        writeScope: [],
        acceptance: [],
        references: [],
        tokenBudget: this.d.settings.get().cards.defaultTokenBudget,
      };
    return { ...withPriorityChange(c, c), project, status: "ready", createdAt };
  }

  /** Card actions come from a project's own chat and touch only that project. */
  ownProject(this: Heart, projectSlug: string | null): Project {
    if (!projectSlug) throw new Error("card actions belong to a project's chat");
    return this.projects.get(projectSlug);
  }

  /**
   * A card may only depend on a card that can still be done: one that exists (or is created in the same action) and
   * is not cancelled. Otherwise it would wait forever.
   */
  refuseDeadDependencies(
    this: Heart,
    existing: Card[],
    created: Map<string, CardStatus>,
    cards: Array<{ id: string; dependsOn: string[] }>,
  ): void {
    const status = new Map<string, CardStatus>([
      ...existing.map((c) => [c.id, c.status] as const),
      ...created,
    ]);
    const dead = cards.flatMap((c) =>
      c.dependsOn
        .filter((d) => d === c.id || !status.has(d) || status.get(d) === "cancelled")
        .map((d) => `${c.id} depends on ${d} (${d === c.id ? "itself" : (status.get(d) ?? "no such card")})`),
    );
    if (dead.length > 0)
      throw new Error(`${dead.join("; ")}. Depend only on cards that exist and are not cancelled.`);
  }

  /**
   * New cards may not close a dependency cycle (FIX-258): through unfinished cards, existing or new, none may come to
   * depend on itself, or every card of the cycle waits forever. Refused with the cycle, so the head can break it.
   */
  refuseDependencyCycles(
    this: Heart,
    existing: ReadonlyArray<Pick<Card, "id" | "status" | "dependsOn">>,
    cards: ReadonlyArray<{ id: string; dependsOn: readonly string[] }>,
  ): void {
    const cycles = newDependencyCycles(existing, cards);
    if (cycles.length === 0) return;
    const told = cycles.map((c) => c.join(" → ")).join("; ");
    throw new Error(
      `dependency cycle: ${told}. Each card waits for the next, so none could start: drop one of these dependencies.`,
    );
  }

  /** A card may only consume a contract that a card produces, like a dependency must exist (FIX-13). */
  refuseUnknownContracts(
    this: Heart,
    existing: Card[],
    cards: Array<{ id: string; consumes: string[]; produces: string[] }>,
  ): void {
    const reason = unknownContracts(existing, cards);
    if (reason) throw new Error(reason);
  }

  /**
   * A card by id or by any card reference (`#12`, `repo#12`, an old `AREA-N` id; boros#891), read from the backend
   * (cardOf: a missing card is read once more, an ambiguous `#12` is refused with the reason).
   */
  async findCard(this: Heart, project: Project, id: string): Promise<Card> {
    return this.cardOf(project, id);
  }

  async unfinishedCard(this: Heart, project: Project, id: string): Promise<Card> {
    const card = await this.findCard(project, id);
    if (card.status === "done" || card.status === "cancelled")
      throw new Error(`${id} is already ${card.status}`);
    return card;
  }
}

/**
 * The dependency cycles new cards would close (FIX-258), each once, as the ids along it from a new card back to it.
 * Done and cancelled cards wait for nothing, so a way through them is no cycle; a new card replaces an existing one
 * with its id.
 */
export function newDependencyCycles(
  existing: ReadonlyArray<Pick<Card, "id" | "status" | "dependsOn">>,
  cards: ReadonlyArray<{ id: string; dependsOn: readonly string[] }>,
): string[][] {
  const deps = new Map<string, readonly string[]>();
  for (const c of existing) if (c.status !== "done" && c.status !== "cancelled") deps.set(c.id, c.dependsOn);
  for (const c of cards) deps.set(c.id, c.dependsOn);
  const cycles: string[][] = [];
  const seen = new Set<string>();
  for (const start of cards) {
    const visited = new Set<string>();
    /** The way from `id` back to `start`, when it has one. */
    const back = (id: string): string[] | null => {
      if (visited.has(id)) return null;
      visited.add(id);
      for (const dep of deps.get(id) ?? []) {
        if (dep === start.id) return [id, dep];
        const rest = back(dep);
        if (rest) return [id, ...rest];
      }
      return null;
    };
    const way = back(start.id);
    if (!way) continue;
    const key = [...new Set(way)].sort().join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    cycles.push(way);
  }
  return cycles;
}

/**
 * Tell the head a routine event without a chat message (boros#1600): the head still hears it with its next turn.
 * Only for what the user sees elsewhere: an event the log narrates (boros#314, ADR 0072: a card's status change or
 * merge, a quota refusal) or the user's own action. A notice no event kind carries yet (a scope or replan wait, a
 * split, a stalled card's nudge or resume, the idle anomaly's start of a card, a failed diagnosis, the result of an
 * update: boros#1642; a sweep card, a yielded slot and the backlog promotion notices already use `quietNote`) stays with `noteForHead` until one does.
 */
export function quietNote(heart: Heart, projectSlug: string | null, note: string, sessionId?: string): void {
  const key = sessionId ?? heart.borosHeadId(projectSlug) ?? `none:${projectSlug ?? ""}`;
  heart.headNotes.set(key, [...(heart.headNotes.get(key) ?? []), note]);
}
