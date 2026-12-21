import { cpus, loadavg, tmpdir } from "node:os";
import {
  type ApproveBatchRequest,
  BOROS_SLUG,
  CARD_PHASES,
  Card,
  type CardPhase,
  type CardStatus,
  type FeastState,
  type Project,
  type QueueEntryView,
  RUNTIMES,
  type RuntimeId,
} from "@boros/shared";
import { z } from "zod";
import { LocalMergeQueue } from "../connectivity/integration";
import { resyncWrites, savedPullRequestNumber } from "../connectivity/resync";
import type { TickInput } from "../detectors";
import { idleWithWorkDetector } from "../detectors/idle";
import type { ProjectFeastState } from "../feast/allocate";
import { heldOnlyUntil } from "../feast/economy";
import type { QuotaWakeup } from "../feast/wakeups";
import type { Heart } from "../heart";
import { footprintLine } from "../janitor/footprint";
import { mergeHistory } from "../pipeline/card-stops";
import { type BlockCause, FREE_RETRY } from "../pipeline/recovery";
import { readRestructures } from "../pipeline/runner/scope";
import { type Combined, testCombined } from "../queue/combined";
import { runScheduledAnalyses } from "../review/schedule";
import { resolveCell } from "../routing/resolve";
import { diagnoseBreakers } from "../safety/breaker-diagnosis-heart";
import {
  addBudgetYield,
  type BudgetPolicy,
  type BudgetYield,
  budgetHold,
  budgetPolicy,
  budgetYieldKey,
  readBudgetYield,
} from "../scheduler/budget-policy";
import {
  concurrencyRules,
  exclusiveFilesIn,
  exclusiveGlobs,
  holderInPhase,
  type PhaseState,
  restructuresOf,
} from "../scheduler/concurrency";
import { dependencyIds, dependencyResolver } from "../scheduler/dependencies";
import { freeDiskGb } from "../scheduler/environment";
import type { RunSample } from "../scheduler/estimate";
import { isCriticalFix, pickPreemptable } from "../scheduler/express";
import { memoryInUse } from "../scheduler/machine";
import { decideParallelism, diskLimit, type LoadSignals } from "../scheduler/parallel";
import { specHoldReason, unproducedContracts } from "../scheduler/preflight";
import {
  dependencyPromotions,
  heldByLongTerm,
  isLongTerm,
  longTermHolds,
  longTermReason,
  type Promotion,
  planPromotions,
} from "../scheduler/promotion";
import { type QueueLine, queueEntries } from "../scheduler/ready-queue";
import { effectiveRisk } from "../scheduler/risk";
import { parseScope, type Scope, scopesOverlap } from "../scheduler/scope";
import { capReason, overCap } from "../scheduler/scope-cap";
import {
  type BatchPlan,
  frozenContracts,
  holder,
  pickBatch,
  planBatch,
  RESERVATION_MAX_MS,
  readyQueue,
  type SchedulingInput,
  type Want,
} from "../scheduler/select";
import {
  breakerRemedy,
  cardInFlight,
  degrades,
  errorBudgetRemedy,
  HOLD_NAMES,
  type Hold,
  holdLine,
  holdReportKey,
  IdleLedger,
  type IdleWithWork,
  idleAlertText,
  idleMinutesText,
  mainRedRemedy,
  readHoldReport,
  sharedFileRemedy,
  specRemedy,
  UNKNOWN,
} from "../scheduler/waits";
import { HeadAction } from "../sessions/protocol";
import { needsPlanning } from "./backlog-pull";
import { quietNote } from "./card-changes";
import { isHeartCard } from "./support";
import { tickSteps } from "./tick-step";

/** Block causes whose retry only runs CI again: they wait while a CI incident pauses the project (FIX-97). */
/**
 * Card statuses whose run still goes on when nothing of it runs in this process: a transient state a restart or a
 * fang finishing its turn passes through, or a card awaiting the user's approval. Its queue entry keeps its place.
 */
const QUEUE_LIVE: ReadonlySet<CardStatus> = new Set<CardStatus>([
  "in_progress",
  "review",
  "awaiting_approval",
  "merging",
]);

const CI_CAUSES: ReadonlySet<BlockCause> = new Set<BlockCause>([
  "ci_failed",
  "ci_cancelled",
  "ci_infrastructure",
]);

/**
 * Each leased card's place in the runner's timeline (project/card → phase state, boros#1426), from the last
 * `card.phase_changed` event of each phase, under the card's id or any old id it had (ADR 0035): one query for every
 * lease, read through the events_card index. An open quota pause also tells what it paused: the phase that ended last
 * before it began (CardPhases.pause ends the open phases, then opens the quota one).
 */
function leasedPhases(db: Heart["d"]["db"]): Map<string, PhaseState> {
  const rows = db.all<{
    project: string;
    card: string;
    phase: string | null;
    state: string | null;
    seq: number;
  }>(
    `WITH lc(project, card_id, ev) AS (
       SELECT project, card_id, card_id FROM leases
       UNION
       SELECT l.project, l.card_id, a.alias FROM leases l
       JOIN card_aliases a ON a.project = l.project AND a.id = l.card_id
     )
     SELECT lc.project AS project, lc.card_id AS card, json_extract(e.data, '$.phase') AS phase,
            json_extract(e.data, '$.state') AS state, MAX(e.seq) AS seq
     FROM lc JOIN events e ON e.project = lc.project AND e.card = lc.ev
     WHERE e.kind = 'card.phase_changed'
     GROUP BY lc.project, lc.card_id, json_extract(e.data, '$.phase')`,
  );
  const known: readonly string[] = CARD_PHASES;
  const byCard = new Map<string, { phase: CardPhase; started: boolean; seq: number }[]>();
  for (const r of rows) {
    if (r.phase === null || !known.includes(r.phase)) continue;
    const key = `${r.project}/${r.card}`;
    const list = byCard.get(key) ?? [];
    list.push({ phase: r.phase as CardPhase, started: r.state === "started", seq: r.seq });
    byCard.set(key, list);
  }
  const out = new Map<string, PhaseState>();
  for (const [key, list] of byCard) {
    const open = new Set(list.filter((p) => p.started).map((p) => p.phase));
    const quota = list.find((p) => p.phase === "quota" && p.started);
    const paused = quota
      ? list
          .filter((p) => !p.started && p.seq < quota.seq)
          .reduce<{ phase: CardPhase; seq: number } | null>((a, p) => (a && a.seq > p.seq ? a : p), null)
      : null;
    out.set(key, paused ? { open, quotaPaused: paused.phase } : { open });
  }
  return out;
}

/**
 * The cached cards of the leases of projects other than `slug` (boros#1426): repositories may be shared, and what
 * they move, split or delete holds whatever their phase. One query.
 */
function otherLeasedCards(db: Heart["d"]["db"], slug: string): Map<string, Card> {
  const out = new Map<string, Card>();
  for (const r of db.all<{ project: string; id: string; json: string }>(
    `SELECT c.project AS project, c.id AS id, c.json AS json FROM leases l
     JOIN cards c ON c.project = l.project AND c.id = l.card_id
     WHERE l.project != ?`,
    slug,
  )) {
    try {
      const parsed = Card.safeParse(JSON.parse(r.json));
      if (parsed.success) out.set(`${r.project}/${r.id}`, parsed.data);
    } catch {
      // An unreadable cached card names nothing: its branch's observed moves still hold.
    }
  }
  return out;
}

/**
 * The kv key of the budget passes (boros#1351): `project/card` to the id of the card's last stop (`stop`) and the event
 * log's last event (`seq`) when it was bitten.
 */
const BUDGET_PASSES_KEY = "budget-passes";
const BudgetPass = z.object({ stop: z.number().int().nonnegative(), seq: z.number().int().nonnegative() });
type BudgetPass = z.infer<typeof BudgetPass>;
const BudgetPasses = z.record(z.string(), BudgetPass);

/** The stored budget passes; an unreadable value reads as none (a pass only spares a feature the error budget). */
function readBudgetPasses(raw: string | null): Record<string, BudgetPass> {
  if (!raw) return {};
  try {
    const parsed = BudgetPasses.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    // Not JSON: the heart wrote it, so this never happens; the error budget holds the cards as it would without one.
    return {};
  }
}

/** The statuses a card a restart interrupted keeps while it resumes (HEART-22). */
const RESUMING: ReadonlySet<CardStatus> = new Set<CardStatus>([
  "in_progress",
  "review",
  "needs_decision",
  "awaiting_approval",
  "merging",
]);

/** The scheduler tick: which cards start, the express and urgent slots, and the merge lock. */
/** Each heart's sweep-card pass under way, and when the last one began (HEART-125). */
const sweepPasses = new WeakMap<Heart, { running: boolean; at: number }>();
/** Sweep cards are looked for at most this often: the ledger changes slowly. */
const SWEEP_PASS_MS = 60_000;

/** Each heart's automatic retries being prepared (`project/card`) and how many have ended (FIX-207). */
const retryRuns = new WeakMap<Heart, { preparing: Set<string>; ended: number }>();

function retriesOf(heart: Heart): { preparing: Set<string>; ended: number } {
  const known = retryRuns.get(heart);
  if (known) return known;
  const runs = { preparing: new Set<string>(), ended: 0 };
  retryRuns.set(heart, runs);
  return runs;
}

/**
 * Automatic backlog promotions per heart (HEART-148): the projects promoting now (ticks overlap) and what was already
 * told about cycles and refused promotions, so each is said once.
 */
const promotionRuns = new WeakMap<Heart, { busy: Set<string>; told: Set<string>; splitting: Set<string> }>();

function promotionsOf(heart: Heart): { busy: Set<string>; told: Set<string>; splitting: Set<string> } {
  const known = promotionRuns.get(heart);
  if (known) return known;
  const runs = { busy: new Set<string>(), told: new Set<string>(), splitting: new Set<string>() };
  promotionRuns.set(heart, runs);
  return runs;
}

/** Why boros promoted a card, as its issue comment says. */
function promotionReason(p: Promotion): string {
  return p.neededBy
    ? `${p.neededBy} is Ready and depends on it, directly or through other backlog cards.`
    : `The ${p.wave} wave starts: the milestone before it is nearly done (\`scheduler.wavePromoteAt\`).`;
}

/** What each heart's last tick decided that its feast state shows: the agent ceiling and the Always Feasting plan. */
const lastRounds = new WeakMap<
  Heart,
  { allowed: number; limitedBy: string | null; plan: { startAt: Date | null; reason: string } }
>();

/** Each heart's card started in the one slot of a degraded hold, by project (boros#1424). */
const degradedRuns = new WeakMap<Heart, Map<string, string>>();

function degradedRunsOf(heart: Heart): Map<string, string> {
  const known = degradedRuns.get(heart);
  if (known) return known;
  const runs = new Map<string, string>();
  degradedRuns.set(heart, runs);
  return runs;
}

/** Each heart's last hold picture by project, which the idle-with-work detector names (boros#1424). */
const holdPictureRuns = new WeakMap<Heart, Map<string, Hold[]>>();

function holdPictures(heart: Heart): Map<string, Hold[]> {
  const known = holdPictureRuns.get(heart);
  if (known) return known;
  const pictures = new Map<string, Hold[]>();
  holdPictureRuns.set(heart, pictures);
  return pictures;
}

/** Hearts whose registry has the idle-with-work detector, and each one's idle ledger (boros#1424). */
const idleWatched = new WeakSet<Heart>();
const idleLedgers = new WeakMap<Heart, IdleLedger>();

export class HeartScheduling {
  /**
   * Sweep cards (HEART-125), in the background, one pass at a time and at most once a minute: settle the sweep cards
   * that ended, judge items that failed too often, and create the sweep cards due. Never holds up the tick.
   */
  sweepLedgers(this: Heart, projects: Project[]): void {
    const last = sweepPasses.get(this);
    const now = this.now().getTime();
    if (last && (last.running || now - last.at < SWEEP_PASS_MS)) return;
    const pass = { running: true, at: now };
    sweepPasses.set(this, pass);
    void (async () => {
      for (const project of projects) {
        const cards = await this.cards(project).catch(() => null);
        if (!cards) continue;
        const created = await this.sweeps.tick(project, cards);
        if (created.length > 0) {
          quietNote(this, project.slug, `Sweep cards created from the sweep ledger: ${created.join(", ")}.`);
          this.wake();
        }
      }
    })()
      .catch((e: unknown) => this.problem(e, "sweep cards"))
      .finally(() => {
        pass.running = false;
      });
  }

  /**
   * What the scheduler plans a project's cards from: the running cards' leases (every project's: repositories may be
   * shared), each marked as writing or only waiting by its status and open phases (boros#1426), the overlap rules
   * with the project's shared-file limits, and how long each card waited (FIX-87).
   */
  schedulingInput(this: Heart, cards: Card[], requestedCard?: string): SchedulingInput {
    const slug = cards[0]?.project ?? "";
    const byKey = new Map(cards.map((c) => [`${c.project}/${c.id}`, c]));
    const phases = leasedPhases(this.d.db);
    const others = otherLeasedCards(this.d.db, slug);
    const observedIn = new Map<string, Map<string, string[]>>();
    const observedOf = (project: string, id: string): string[] => {
      let m = observedIn.get(project);
      if (!m) {
        m = readRestructures(this.d.db, project);
        observedIn.set(project, m);
      }
      return m.get(id) ?? [];
    };
    const leased = this.d.db
      .all<{ project: string; card_id: string; scopes: string }>(
        "SELECT project, card_id, scopes FROM leases",
      )
      .map((r) => {
        let scopes: Scope[];
        try {
          scopes = JSON.parse(r.scopes) as Scope[];
        } catch {
          // An unreadable lease is taken to cover its whole repository: a false overlap only costs parallelism.
          scopes = [{ repo: byKey.get(`${r.project}/${r.card_id}`)?.repo ?? "", glob: "**" }];
        }
        const key = `${r.project}/${r.card_id}`;
        const card = byKey.get(key);
        const state = phases.get(key) ?? { open: new Set() };
        if (card || r.project === slug)
          return holderInPhase(holder(r.card_id, scopes, card), card?.status, state);
        // A card of another project sharing a repository: it is no card of this plan (its type and plan stay out of
        // the budget and symbol rules), but what it moves, splits or deletes, by its text or its branch, stays its
        // alone whatever its phase; a refactor, whose locks need the card, keeps counting as a writer.
        const other = others.get(key);
        const repo = other?.repo ?? scopes[0]?.repo ?? "";
        const moves = [
          ...restructuresOf(other),
          ...observedOf(r.project, r.card_id).map((p) => parseScope(p, repo)),
        ];
        const h = holder(r.card_id, scopes, undefined, moves);
        return other?.type === "refactor" ? h : holderInPhase(h, other?.status, state);
      });
    const s = this.d.settings.get().scheduler;
    const globs = exclusiveGlobs(s);
    const exclusiveFiles = new Map<string, string[]>();
    for (const repo of this.projects.list().find((p) => p.slug === slug)?.repos ?? []) {
      const files = this.repoFiles.files(repo.path);
      if (files) exclusiveFiles.set(repo.name, exclusiveFilesIn(files, globs));
    }
    const rules = concurrencyRules(
      s,
      this.conflictFeedback.limit(slug, s.sharedFileConcurrency),
      exclusiveFiles,
    );
    const now = this.now().getTime();
    const budget = this.budgetFor(slug, requestedCard);
    const released = new Set(
      [...this.reservedSince]
        .filter(([key, since]) => key.startsWith(`${slug}/`) && now - since > RESERVATION_MAX_MS)
        .map(([key]) => key.slice(slug.length + 1)),
    );
    return {
      cards,
      frozenContracts: frozenContracts(cards),
      leased,
      rules,
      waited: this.scopeWaits.waited(slug),
      released,
      waitsOn: this.runningWaits(),
      // Files cards' branches were seen to move or delete: each card holds them alone until it merges (HEART-169).
      restructures: readRestructures(this.d.db, slug),
      ...(budget ? { budget } : {}),
      queued: new Set(
        this.queue
          .view(slug)
          .queue.filter((e) => e.state !== "approval")
          .map((e) => e.card)
          // Offline, a card waiting in the local merge queue does not hold its dependents either (boros#695).
          .concat(
            this.connectivity.isOffline()
              ? new LocalMergeQueue({ get: (k) => this.d.db.kvGet(k), set: (k, v) => this.d.db.kvSet(k, v) })
                  .list(slug)
                  .map((e) => e.card)
              : [],
          ),
      ),
    };
  }

  /**
   * The error budget policy in force for a project (boros#1199): while one of boros's SLOs is burned, the boros
   * project's fix cards go first and its feature cards yield to them, within slo.burnFeatureSlots (boros#1399). Other
   * projects are never read.
   */
  budgetOf(this: Heart, slug: string): BudgetPolicy | undefined {
    return slug === BOROS_SLUG ? budgetPolicy(slug, this.errorBudget.current()) : undefined;
  }

  /**
   * The error budget policy the scheduler and the inspector apply to a project's cards: `budgetOf`, with the cards
   * holding a budget pass (boros#1351), the card a bite or a restart asks for now, and how many features may run at
   * once (slo.burnFeatureSlots, boros#1399). Passes are read only while a policy is in force.
   */
  budgetFor(this: Heart, slug: string, requestedCard?: string): BudgetPolicy | undefined {
    const budget = this.budgetOf(slug);
    if (!budget) return undefined;
    const passes = this.budgetPasses(slug);
    // What ends the burn (boros#1424): fix cards merging, in flight while one runs or can start.
    const fixes = this.cachedCards(slug)
      .filter((c) => c.type === "fix" && c.status !== "done" && c.status !== "cancelled")
      .map((c) => ({ id: c.id, status: c.status, running: this.running.has(`${slug}/${c.id}`) }));
    return {
      ...budget,
      remedy: errorBudgetRemedy(fixes),
      featureSlots: this.d.settings.get().slo.burnFeatureSlots,
      ...(passes.size > 0 ? { passes } : {}),
      ...(requestedCard ? { requestedCard } : {}),
    };
  }

  /**
   * A named bite started this card (boros#1351): it keeps a budget pass through its own automatic retries, so the
   * error budget never holds the retry of work the user asked for. Stored in the kv table, so it survives a restart,
   * with the card's last stop and the event log's last event so far: what happens after them ends the pass.
   */
  grantBudgetPass(this: Heart, project: string, card: string): void {
    const stop =
      this.d.db.get<{ id: number | null }>(
        "SELECT MAX(id) AS id FROM card_stops WHERE project = ? AND card_id = ?",
        project,
        card,
      )?.id ?? 0;
    const seq = this.d.db.get<{ seq: number | null }>("SELECT MAX(seq) AS seq FROM events")?.seq ?? 0;
    const passes = readBudgetPasses(this.d.db.kvGet(BUDGET_PASSES_KEY));
    // Only the boros project's budget is ever burned, so nothing else prunes the passes of other projects: forget
    // the passes of cards the cache knows are done or cancelled whenever a new one is stored.
    for (const key of Object.keys(passes)) {
      const slug = key.slice(0, key.indexOf("/"));
      const status = this.cachedCard(slug, key.slice(slug.length + 1))?.status;
      if (status === "done" || status === "cancelled") delete passes[key];
    }
    passes[`${project}/${card}`] = { stop, seq };
    this.d.db.kvSet(BUDGET_PASSES_KEY, JSON.stringify(passes));
  }

  /**
   * The project's cards holding a budget pass (boros#1351). A pass ends, and is forgotten, once its card merged or
   * was done or cancelled since the bite, or once a stop since the bite has no automatic retry: it waits for a human,
   * so a later Ready state is a new start the error budget holds. Read from the event log and the stop history, so a
   * card that ended while no budget was burned (nothing read its pass then) and was reopened since loses it too. A
   * card the cache does not know yet keeps its pass.
   */
  budgetPasses(this: Heart, slug: string): Set<string> {
    const passes = readBudgetPasses(this.d.db.kvGet(BUDGET_PASSES_KEY));
    const held = new Set<string>();
    let ended = false;
    for (const [key, since] of Object.entries(passes)) {
      if (!key.startsWith(`${slug}/`)) continue;
      const id = key.slice(slug.length + 1);
      const card = this.cachedCard(slug, id);
      const current = card?.id ?? id;
      const human = this.d.db.get<{ n: number }>(
        "SELECT 1 AS n FROM card_stops WHERE project = ? AND card_id = ? AND id > ? AND plan != 'retry' LIMIT 1",
        slug,
        current,
        since.stop,
      );
      // A card's events may carry an older id it had (ADR 0035): its aliases count too.
      const finished = this.d.db.get<{ n: number }>(
        `SELECT 1 AS n FROM events
         WHERE project = ? AND seq > ?
           AND (card = ? OR card IN (SELECT alias FROM card_aliases WHERE project = ? AND id = ?))
           AND (kind = 'card.merged'
             OR (kind = 'card.status_changed' AND json_extract(data, '$.to') IN ('done', 'cancelled')))
         LIMIT 1`,
        slug,
        since.seq,
        current,
        slug,
        current,
      );
      if (card?.status === "done" || card?.status === "cancelled" || human || finished) {
        delete passes[key];
        ended = true;
        continue;
      }
      held.add(card?.id ?? id);
    }
    if (ended) this.d.db.kvSet(BUDGET_PASSES_KEY, JSON.stringify(passes));
    return held;
  }

  /** What features did under the current burn of the project's error budget (boros#1399), or null. */
  budgetYield(this: Heart, slug: string): BudgetYield | null {
    return readBudgetYield(this.d.db.kvGet(budgetYieldKey(slug)));
  }

  /**
   * After a tick's starts (boros#1399): count the features that yielded their slot to a non-feature card and those
   * that started under slo.burnFeatureSlots, once each per burn, and keep the digest's note of the burn up to date.
   * Once the budget no longer burns, the record is forgotten (the digest keeps its note).
   */
  budgetYieldRound(this: Heart, slug: string, round: { yielded: Set<string>; ran: Set<string> }): void {
    const budget = this.budgetOf(slug);
    const key = budgetYieldKey(slug);
    const prev = readBudgetYield(this.d.db.kvGet(key));
    if (!budget) {
      if (prev) this.d.db.kvSet(key, "");
      return;
    }
    if (!prev && round.yielded.size === 0 && round.ran.size === 0) return;
    const next = addBudgetYield(prev, this.now().toISOString(), round);
    if (!next) return;
    this.d.db.kvSet(key, JSON.stringify(next));
    this.digest.recordBudgetYield(slug, next, this.d.settings.get().slo.burnFeatureSlots);
    this.hub.publish({ type: "digest.updated", project: slug }, slug);
  }

  /**
   * The project's Ready, unblocked cards in selection order, each with its position and reason (HEART-120). Read from
   * the card cache (boardCards): it never waits on GitHub once the project was listed.
   */
  async cardQueue(this: Heart, project: Project): Promise<QueueLine[]> {
    return this.queueOf(project.slug, await this.boardCards(project));
  }

  /** The queue of a project's cards already read (rattle reads them itself). */
  queueOf(this: Heart, slug: string, cards: Card[]): QueueLine[] {
    return queueEntries(this.schedulingInput(this.asPlanned(slug, cards)), (c) => !isHeartCard(c));
  }

  /**
   * After a scheduling round of a project: note since when each aged card holds its reservation, log one released
   * for being older than an hour, and log each reservation cycle the plan broke (FIX-110).
   */
  reservationRound(this: Heart, slug: string, plan: BatchPlan): void {
    const now = this.now().getTime();
    const prefix = `${slug}/`;
    for (const key of [...this.reservedSince.keys()])
      if (
        key.startsWith(prefix) &&
        !plan.reserving.has(key.slice(prefix.length)) &&
        !this.releasedNow(slug, key, now)
      )
        this.reservedSince.delete(key);
    for (const id of plan.reserving)
      if (!this.reservedSince.has(`${prefix}${id}`)) this.reservedSince.set(`${prefix}${id}`, now);
    for (const [key, since] of this.reservedSince) {
      if (!key.startsWith(prefix) || now - since <= RESERVATION_MAX_MS) continue;
      const log = `released:${key}:${since}`;
      if (this.reservationLogs.has(log)) continue;
      this.reservationLogs.add(log);
      this.d.log?.warn(
        `scheduler: released the reservation of ${key.slice(prefix.length)} in ${slug}, held more than an hour; other cards may take its files`,
      );
    }
    for (const b of plan.broken) {
      const log = `cycle:${slug}/${b.by}:${b.card}`;
      if (this.reservationLogs.has(log)) continue;
      this.reservationLogs.add(log);
      this.d.log?.warn(
        `scheduler: broke a reservation cycle in ${slug}: ${b.by} waits for ${b.until}, which waits on ${b.card}; ${b.card} takes the reserved files`,
      );
    }
  }

  /** Whether a card's reservation is released (held over an hour) and it still waits: its age stays to keep it so. */
  releasedNow(this: Heart, slug: string, key: string, now: number): boolean {
    const since = this.reservedSince.get(key);
    return (
      since !== undefined &&
      now - since > RESERVATION_MAX_MS &&
      this.scopeWaits.reason(slug, key.slice(slug.length + 1)) !== null
    );
  }

  /**
   * A card merged: record whether it needed conflict rework, with the files, runs and rebases it took (HEART-163), and
   * move the shared-file limit when due (FIX-87).
   */
  mergeOutcome(this: Heart, project: string, card: string): void {
    this.recordCardMerged(project, card);
    // The merge may have added a migration.
    this.repoFiles.invalidate();
    // Main moved: the next tick reads its CI again (FIX-110).
    for (const key of [...this.mainCheckedAt.keys()])
      if (key.startsWith(`${project}/`)) this.mainCheckedAt.delete(key);
    // Conflict rework: a stop for a conflict, or conflicts resolved within a run (early integration, the merge lock,
    // FIX-238), which never stop the card.
    const history = mergeHistory(this.d.db, project, card);
    const conflict =
      (this.recovery.get(project, card)?.attempts.conflict ?? 0) > 0 || history.conflictFiles.length > 0;
    const s = this.d.settings.get().scheduler;
    const change = this.conflictFeedback.recordMerge(
      project,
      card,
      conflict,
      s.sharedFileConcurrency,
      s.maxConflictShare,
      history,
    );
    if (!change) return;
    this.digest.recordNote(project, {
      ref: `shared-file-limit:${card}`,
      title: `Shared-file limit ${change.to < change.from ? "lowered" : "raised"} to ${change.to}`,
      detail: change.detail,
    });
    this.hub.publish({ type: "digest.updated", project }, project);
  }

  /**
   * Append the one `card.merged` event of a merged card, with the number of its pull request (HEART-185). A merge
   * recorded twice for the same pull request (a restart replaying it) appends nothing more; a card whose pull request
   * is unknown records none.
   */
  recordCardMerged(this: Heart, project: string, card: string): void {
    const saved = this.d.db.kvGet(`pr:${project}/${card}`);
    let number: unknown;
    try {
      number = saved ? (JSON.parse(saved) as { number?: unknown }).number : undefined;
    } catch {
      // A value written by hand: the merge stays unrecorded, never a failed card.
      return;
    }
    if (typeof number !== "number" || !Number.isInteger(number) || number <= 0) return;
    const known = this.d.db.get<{ n: number }>(
      "SELECT 1 AS n FROM events WHERE project = ? AND card = ? AND kind = 'card.merged' AND json_extract(data, '$.pr') = ?",
      project,
      card,
      number,
    );
    if (known) return;
    this.events.append({ kind: "card.merged", project, card, actor: "heart", data: { pr: number } });
  }

  /**
   * The next card to start: of the cards passing `filter`, in the scheduler's order, the first that `want` accepts and
   * that can start now. Every card passing `filter` competes, so a path that starts one given card (`want`) still
   * respects the files reserved for the aged cards ahead of it (FIX-99). A card whose start is in flight is never
   * picked again (launch would start nothing and the slot would be spent), though its lease still holds its files.
   */
  pick(
    this: Heart,
    cards: Card[],
    filter: (c: Card) => boolean,
    want: Want = () => true,
    requestedCard?: string,
  ): Card | undefined {
    return this.pickPlan(cards, filter, want, requestedCard).picked[0];
  }

  /** pick's plan: what it picks, with the features the error budget held or let run (boros#1399). */
  pickPlan(
    this: Heart,
    cards: Card[],
    filter: (c: Card) => boolean,
    want: Want = () => true,
    requestedCard?: string,
  ): BatchPlan {
    const idle = (c: Card) => !this.running.has(`${c.project}/${c.id}`) && want(c);
    return planBatch(this.schedulingInput(cards, requestedCard), 1, this.startable(cards, filter), idle);
  }

  /** The cards the heart may start, among those passing `filter`. */
  startable(this: Heart, cards: Card[], filter: (c: Card) => boolean): (c: Card) => boolean {
    const unproduced = unproducedContracts(cards);
    const now = this.now();
    const resuming = new Set(this.resumeList());
    const ready = new Map<string, Card[]>();
    // A Ready card a long-term backlog card holds never starts: it is no candidate for a breaker's one try (ADR 0109).
    const parked = heldByLongTerm(cards);
    const readyIn = (project: string): Card[] => {
      const known = ready.get(project);
      if (known) return known;
      const list = cards.filter((c) => c.project === project && c.status === "ready" && !parked.has(c.id));
      ready.set(project, list);
      return list;
    };
    return (c) =>
      !isHeartCard(c) &&
      // A kill switch holds every card; an open circuit breaker every new one that can touch its failing area
      // (HEART-36, FIX-249).
      this.safetyHoldCard(c, resuming.has(`${c.project}/${c.id}`), readyIn(c.project)) === null &&
      !unproduced.has(c.id) &&
      // A spec-backed card waits for its spec on the default branch (ADR 0036).
      this.specHold(c) === null &&
      !this.editing.has(`${c.project}/${c.id}`) &&
      // The judge decides its refreshed write scope first (FIX-107).
      !this.scopePending(c.project, c.id) &&
      // Its split failed: it never starts above scheduler.scopeCap (FIX-1152).
      !this.splitHeld(c.project, c) &&
      // Paused for quota: it stays in Ready, held until its stored wake-up is due (HEART-23).
      !this.wakeups.holding(c.project, c.id, now) &&
      // Main is red: only the incident's fix starts (FIX-110).
      this.mainHold(c.project, c) === null &&
      // On a low battery no card starts (boros#1555).
      this.batteryHold() === null &&
      // planBatch applies the error budget: features yield to fixes, within slo.burnFeatureSlots (boros#1399).
      filter(c);
  }

  /**
   * Why a card of the project may not start now for the kill switch or the circuit breaker (HEART-36), or null. A card
   * a restart interrupted resumes through an open breaker (it is running work, not a new card), never a kill switch.
   */
  safetyHold(this: Heart, project: string, resuming: boolean): string | null {
    const killed = this.safety.killReason(project);
    if (killed) return killed;
    return resuming ? null : this.safety.startHold(project);
  }

  /**
   * Why this card may not start now for the kill switch or the circuit breaker, or null (FIX-249): an open breaker
   * diagnosed holds only the cards whose write scope can touch its failing area, and half-open lets only its one try
   * start, chosen among the project's `ready` cards. A card a restart interrupted resumes through an open breaker.
   */
  safetyHoldCard(this: Heart, card: Card, resuming: boolean, ready: readonly Card[]): string | null {
    const killed = this.safety.killReason(card.project);
    if (killed) return killed;
    return resuming ? null : this.safety.cardHold(card.project, card, ready);
  }

  /**
   * Which of a project's cards the tick may start now: the economy's filter (an eat takes every risk, self-consumption
   * only its eligible ones), and, for a start that comes from self-consumption alone, no card routed to a runtime that
   * refused a card's turn for quota until that wake-up is due or a reading shows the window reset (ADR 0051,
   * boros#1203). Cards routed to other runtimes keep starting. The pending wake-ups are read once per call.
   */
  dispatchable(this: Heart, project: string): (c: Card) => boolean {
    const eligible = this.economy.eligible(project);
    if (!this.economy.selfConsumed(project)) return eligible;
    const held = this.quotaHeldRuntimes();
    if (held.size === 0) return eligible;
    return (c) => eligible(c) && !held.has(this.cardRuntime(project, c));
  }

  /**
   * Why self-consumption starts no card of this one's runtime now, or null (boros#1203): another card of that runtime
   * waits for a quota wake-up that is not due. Null whenever the start would come from an eat or a paused eat's try.
   */
  runtimeQuotaHold(this: Heart, project: string, card: Card): string | null {
    if (!this.economy.selfConsumed(project)) return null;
    const runtime = this.cardRuntime(project, card);
    const w = this.quotaHeldRuntimes().get(runtime);
    if (!w) return null;
    return `quota: ${runtime} refused ${w.card}'s turn for its ${w.window} window; self-consumption starts no card of ${runtime} until ${w.wakeAt} or a reading shows the window reset`;
  }

  /** Runtimes with a pending quota wake-up not due yet, each with its soonest one (ADR 0051). */
  quotaHeldRuntimes(this: Heart): Map<RuntimeId, QuotaWakeup> {
    const now = this.now().toISOString();
    const held = new Map<RuntimeId, QuotaWakeup>();
    for (const w of this.wakeups.pending())
      if (w.runtime !== null && w.wakeAt > now && !held.has(w.runtime)) held.set(w.runtime, w);
    return held;
  }

  /** The runtime a card's fang would run on: its pinned model's (UI-50), or the routing matrix's pick (ADR 0056). */
  cardRuntime(this: Heart, project: string, card: Card): RuntimeId {
    if (card.modelOverride) return card.modelOverride.runtime;
    const s = this.d.settings.get();
    const cell = resolveCell(s, "fang", effectiveRisk(card, project, s), {
      installed: (runtime) => this.d.adapters[runtime] !== undefined,
      cooling: (entry) => this.sessions.cooldowns.cooling(entry.id),
    });
    return s.ais.find((e) => e.id === cell.pick)?.runtime ?? this.economy.runtime();
  }

  /**
   * Why a spec-backed card may not start yet: its spec folder is not on its repository's default branch, or that is not
   * known yet (ADR 0036). Null for any other card, and once the spec is there. Never waits: an unknown answer starts a
   * check in the background, which wakes the loop when it settles.
   */
  specHold(this: Heart, card: Card): string | null {
    if (!card.spec) return null;
    const repo = this.projects
      .list()
      .find((p) => p.slug === card.project)
      ?.repos.find((r) => r.name === card.repo);
    if (!repo) return specHoldReason(card, "missing");
    return specHoldReason(card, this.specGate.presence(repo.path, card.spec.dir));
  }

  /** Whether a card of any project runs in this process now (a lease names only the card's id). */
  runsNow(this: Heart, id: string): boolean {
    for (const key of this.running.keys()) if (key.endsWith(`/${id}`)) return true;
    return false;
  }

  /**
   * The holds over one Ready card that declare a remedy (boros#1424, ADR 0101): an open circuit breaker, a red main,
   * a spec not on the default branch, and a wait for files (`plan`: the scheduler's plan over the project's cards). The
   * kill switch is the user's brake and declares none; the error budget's remedy is in its policy's reasons.
   */
  cardHolds(
    this: Heart,
    card: Card,
    ready: readonly Card[],
    plan: BatchPlan | null,
  ): Array<Omit<Hold, "cards">> {
    const holds: Array<Omit<Hold, "cards">> = [];
    const known = (id: string) => this.cachedCard(card.project, id);
    const breaker = this.safety.killReason(card.project)
      ? null
      : this.safety.cardHold(card.project, card, ready);
    if (breaker) {
      const v = this.safety.breakers.view(card.project);
      const trial =
        v.trial ?? (v.state === "half_open" ? this.safety.breakers.trialCard(card.project, ready)?.id : null);
      const t = trial ? known(trial) : undefined;
      holds.push({
        kind: "circuit-breaker",
        reason: breaker,
        remedy: breakerRemedy({
          state: v.state,
          halfOpenAt: v.halfOpenAt,
          trial: trial ?? null,
          ...(t ? { trialStatus: t.status } : {}),
          trialRunning: trial ? this.runsNow(trial) : false,
        }),
      });
    }
    const main = this.mainHold(card.project, card);
    if (main) {
      const fix = this.mainHealth.incident(card.project, card.repo)?.fixCard ?? null;
      const f = fix ? known(fix) : undefined;
      // An infrastructure hold (boros#1449) has no fix card: it ends when main's CI passes, which boros keeps
      // checking, so it stays in flight (no degrade, ADR 0101).
      const infra = this.mainHealth.infraHold(card.project, card.repo) !== null;
      holds.push({
        kind: "main-red",
        reason: main,
        remedy: infra
          ? { by: "main's CI passing", at: UNKNOWN, inFlight: true }
          : mainRedRemedy({
              fixCard: fix,
              ...(f ? { fixStatus: f.status } : {}),
              fixRunning: fix ? this.runsNow(fix) : false,
            }),
      });
    }
    const spec = this.specHold(card);
    if (spec && card.spec) {
      const dir = parseScope(`${card.spec.dir.replace(/\/+$/, "")}/**`, card.repo);
      const writer = this.cachedCards(card.project).find(
        (c) =>
          c.id !== card.id &&
          cardInFlight(c.status, this.runsNow(c.id)) &&
          c.writeScope.some((w) => scopesOverlap(parseScope(w, c.repo), dir)),
      );
      holds.push({
        kind: "spec",
        reason: spec,
        remedy: specRemedy(
          card.spec.dir,
          spec.startsWith("boros is checking") ? "unknown" : "missing",
          writer?.id ?? null,
        ),
      });
    }
    const files = plan?.waiting.get(card.id);
    if (files) {
      const holders = (plan?.blockedBy.get(card.id) ?? []).map((id) => {
        const c = known(id);
        return { id, ...(c ? { status: c.status } : {}), running: this.runsNow(id) };
      });
      holds.push({ kind: "shared-file", reason: files, remedy: sharedFileRemedy(holders) });
    }
    return holds;
  }

  /**
   * The holds over a project's Ready cards now, each with its remedy and the cards it holds, and the Ready cards (in
   * the scheduler's order) whose every hold is degraded: nothing fixes its cause, so one of them may take one slot.
   * Cards held for another reason (editing, the judge, quota, the error budget, an unproduced contract) are never
   * candidates, nor is a card a spec hold holds (a spec hold never degrades: see `degrades`).
   */
  holdPicture(this: Heart, slug: string, cards: Card[]): { holds: Hold[]; degraded: Card[] } {
    // Not the cards a long-term backlog card holds (ADR 0109): none can be a breaker's half-open try.
    const parked = heldByLongTerm(cards);
    const ready = cards.filter((c) => c.status === "ready" && !isHeartCard(c) && !parked.has(c.id));
    if (ready.length === 0) return { holds: [], degraded: [] };
    const eligible = this.dispatchable(slug);
    const unproduced = unproducedContracts(cards);
    const now = this.now();
    const free = (c: Card) =>
      !isHeartCard(c) &&
      !unproduced.has(c.id) &&
      !this.editing.has(`${slug}/${c.id}`) &&
      !this.scopePending(slug, c.id) &&
      !this.splitHeld(slug, c) &&
      !this.wakeups.holding(slug, c.id, now) &&
      eligible(c);
    const input = this.schedulingInput(cards);
    const plan = planBatch(input, this.d.settings.get().scheduler.maxAgents, free);
    const grouped = new Map<string, Hold>();
    const degraded: Card[] = [];
    for (const card of readyQueue(input)) {
      if (this.running.has(`${slug}/${card.id}`)) continue;
      const holds = this.cardHolds(card, ready, plan);
      const held = plan.budgetHeld.get(card.id);
      const budget = held && input.budget ? budgetHold(input.budget, held.why) : null;
      const shown = budget
        ? [...holds, { kind: "error-budget" as const, reason: budget.reason, remedy: budget.remedy }]
        : holds;
      for (const h of shown) {
        const key = `${h.kind}\n${h.remedy.by}`;
        const known = grouped.get(key);
        if (known) known.cards.push(card.id);
        else grouped.set(key, { ...h, cards: [card.id] });
      }
      if (
        holds.length > 0 &&
        holds.every((h) => !h.remedy.inFlight && degrades(h.kind)) &&
        free(card) &&
        !plan.budgetHeld.has(card.id) &&
        !this.safety.killReason(slug)
      )
        degraded.push(card);
    }
    return { holds: [...grouped.values()], degraded };
  }

  /**
   * Holds that degrade (boros#1424): a hold whose remedy is not in flight (no fix card running or startable, no
   * half-open try possible, or its cause already gone) holds all but one slot of its project instead of every card.
   * In each eating project with no degraded start still running, the first Ready card whose every hold is degraded
   * starts, with a log line saying why. Also stores what the scheduler reports of the project's holds for
   * inspect_scheduler. Returns how many cards started.
   */
  startDegraded(
    this: Heart,
    projects: Project[],
    cardsBy: Map<string, Card[]>,
    eating: readonly string[],
    slots: number,
  ): number {
    const runs = degradedRunsOf(this);
    let started = 0;
    for (const slug of eating) {
      const cards = cardsBy.get(slug) ?? [];
      const picture = this.holdPicture(slug, cards);
      holdPictures(this).set(slug, picture.holds);
      this.recordHolds(slug, picture.holds);
      const prior = runs.get(slug);
      if (started >= slots || (prior && this.running.has(prior))) continue;
      const project = projects.find((p) => p.slug === slug);
      const card = picture.degraded[0];
      if (!project || !card) continue;
      const key = `${slug}/${card.id}`;
      const why = picture.holds
        .filter((h) => h.cards.includes(card.id))
        .map(holdLine)
        .join("; ");
      this.launch(project, card, false, true);
      if (!this.running.has(key)) continue;
      runs.set(slug, key);
      this.markStarted(cardsBy, slug, card.id);
      this.d.log?.warn(`scheduler: ${key} takes the one slot of a degraded hold: ${why}`);
      started++;
    }
    return started;
  }

  /** Store the holds the scheduler reports for a project (inspect_scheduler reads them), when they changed. */
  recordHolds(this: Heart, slug: string, holds: Hold[]): void {
    const key = holdReportKey(slug);
    const prev = readHoldReport(this.d.db.kvGet(key));
    if (prev && JSON.stringify(prev.holds) === JSON.stringify(holds)) return;
    if (!prev && holds.length === 0) return;
    this.d.db.kvSet(key, JSON.stringify({ at: this.now().toISOString(), holds }));
  }

  /**
   * When a project's Ready cards are free again, if every one is held only by a hold with a known expiry (boros#1424):
   * a quota wake-up (its wakeAt) or an open breaker (its halfOpenAt). Null otherwise: the eat ends as before.
   */
  heldUntil(this: Heart, slug: string, cards: Card[]): string | null {
    // A card a long-term backlog card holds waits for no expiry, and never keeps an eat (ADR 0109).
    const parked = heldByLongTerm(cards);
    const ready = cards.filter((c) => c.status === "ready" && !isHeartCard(c) && !parked.has(c.id));
    const now = this.now();
    const breaker = this.safety.breakers.view(slug);
    return heldOnlyUntil(
      ready.map((c) => {
        const wake = this.wakeups.holding(slug, c.id, now);
        if (wake) return wake.wakeAt;
        if (
          breaker.state === "open" &&
          breaker.halfOpenAt !== null &&
          !this.safety.killReason(slug) &&
          this.safety.cardHold(slug, c, ready) !== null
        )
          return breaker.halfOpenAt;
        return null;
      }),
    );
  }

  /**
   * The idle-with-work detector's reading (boros#1424): the eating projects with free agent slots, quota available and
   * Ready cards, each with the causes of the holds over its Ready cards this tick (`no hold` when none declares one).
   */
  idleWithWork(this: Heart, input: TickInput): IdleWithWork[] {
    if (input.holding) return [];
    const s = this.d.settings.get().scheduler;
    const active = this.activeCount();
    const out: IdleWithWork[] = [];
    for (const [slug, cards] of input.cardsBy) {
      // A card a long-term backlog card holds is not idle work: boros never starts that card's dependency (ADR 0109).
      const parked = heldByLongTerm(cards);
      const ready = cards.filter((c) => c.status === "ready" && !isHeartCard(c) && !parked.has(c.id));
      // Quota is available unless the window Feast plans around is known full: an unknown reading holds nothing back.
      const quota = this.economy.quotaRoom() || this.economy.windowPct() === null;
      if (ready.length === 0 || !quota) continue;
      if (decideParallelism(active, ready.length, input.load, s).allowed <= active) continue;
      const holds = holdPictures(this).get(slug) ?? [];
      out.push({ project: slug, causes: [...new Set(holds.map((h) => HOLD_NAMES[h.kind]))] });
    }
    return out;
  }

  /** Register the idle-with-work detector in the heart's registry, once (boros#1424). */
  watchIdleWithWork(this: Heart): void {
    if (idleWatched.has(this)) return;
    idleWatched.add(this);
    const ledger = new IdleLedger({ get: (k) => this.d.db.kvGet(k), set: (k, v) => this.d.db.kvSet(k, v) });
    idleLedgers.set(this, ledger);
    const shown = new Map<string, string>();
    this.detectors.registerOnce(
      idleWithWorkDetector({
        idle: (input) => this.idleWithWork(input),
        ledger,
        alertMinutes: () => this.d.settings.get().scheduler.idleAlertMinutes,
        alert: (a) => {
          const text = idleAlertText(a);
          this.noteForHead(a.project, text);
          this.digest.recordNote(a.project, {
            ref: `idle-with-work:${a.since}`,
            title: "Idle with Ready work",
            detail: text,
          });
          this.hub.publish({ type: "digest.updated", project: a.project }, a.project);
        },
        minutes: (project, m) => {
          const text = idleMinutesText(m);
          if (!text || shown.get(project) === text) return;
          shown.set(project, text);
          this.digest.recordIdleMinutes(project, m);
        },
      }),
    );
  }

  /**
   * The project's Ready cards as the heart last stored them: the candidates for a half-open breaker's one try. Never
   * one a long-term backlog card holds (ADR 0109): it cannot start, so as the try it would hold every other card.
   */
  readyCached(this: Heart, project: string): Card[] {
    const cards = this.cachedCards(project);
    const parked = heldByLongTerm(cards);
    return cards.filter((c) => c.status === "ready" && !parked.has(c.id));
  }

  /** Why a card cannot take its files now because they are reserved for an aged card ahead of it, or null (FIX-99). */
  reservedReason(this: Heart, cards: Card[], id: string, filter: (c: Card) => boolean): string | null {
    const plan = planBatch(
      this.schedulingInput(cards, id),
      1,
      this.startable(cards, filter),
      (c) => c.id === id,
    );
    return plan.reserved.has(id) ? (plan.waiting.get(id) ?? null) : null;
  }

  /**
   * Start again the cards a restart interrupted, in the free slots, before any new card and whatever the project's
   * eat state. A card interrupted mid-run keeps the status it had (in progress, review, waiting for the user) and resumes
   * its session (HEART-22). Like any card they wait while the disk is low or no slot is free (principle 7). A card
   * that is neither Ready nor in its run's status any more (the user cancelled it) or whose project was removed is
   * forgotten; one being edited, whose
   * write scope overlaps a running card's lease, or whose project's cards cannot be read, waits for a later tick.
   * Returns the slots left.
   */
  async resumeRecovered(
    this: Heart,
    projects: Project[],
    cardsBy: Map<string, Card[]>,
    slots: number,
  ): Promise<number> {
    const keys = this.resumeList();
    if (keys.length === 0) return slots;
    let free = slots;
    const left: string[] = [];
    for (const key of keys) {
      const slash = key.indexOf("/");
      const slug = key.slice(0, slash);
      const id = key.slice(slash + 1);
      const project = projects.find((p) => p.slug === slug);
      if (!project) {
        // Its project was removed: it never resumes, so its run ends here with its checkpoint (HEART-22).
        this.runner.checkpoints.clear(slug, id);
        continue;
      }
      if (this.running.has(key)) continue;
      if (this.diskLow || free <= 0) {
        left.push(key);
        continue;
      }
      // Its write scope is refreshed as it starts (launch): the refresh never holds up the tick (FIX-117).
      const cards =
        cardsBy.get(slug) ??
        (await this.cards(project).catch((e: unknown) => {
          this.problem(e, `card list of ${slug} to resume ${id} after a restart`);
          return null;
        }));
      if (!cards) {
        left.push(key);
        continue;
      }
      const card = cards.find((c) => c.id === id);
      // A card interrupted mid-run keeps its status while it resumes (HEART-22): it is planned as a Ready one.
      const resuming = card !== undefined && RESUMING.has(card.status);
      if (!card || (card.status !== "ready" && !resuming)) {
        // Gone, or moved out of its run (cancelled, done, blocked, back in the backlog): it is not resumed, so its
        // checkpoint is cleared and the janitor may remove its worktree once its run is over (HEART-22).
        this.runner.checkpoints.clear(slug, id);
        continue;
      }
      // Like any start, it waits while it is being edited, its write scope overlaps a running card's lease, it is
      // held for a quota reset or a contract it consumes is not ready (recover() released every lease, so nothing
      // else guards the scope). It competes with the cards its project may start, so it respects their reservations
      // (FIX-99).
      const eligible = this.economy.eligible(slug);
      const picked = this.pick(
        this.asPlanned(slug, cards),
        (c) => c.id === id || eligible(c),
        (c) => c.id === id,
        id,
      );
      if (!picked) {
        left.push(key);
        continue;
      }
      this.launch(project, resuming ? { ...picked, status: card.status } : picked);
      if (cardsBy.has(slug)) this.markStarted(cardsBy, slug, id);
      free--;
    }
    this.saveResumeList(left);
    return free;
  }

  /**
   * Start the cards bites deferred (FIX-69), in the queue's order, in the free slots, whether or not their project
   * eats: a bite asked for them. Each waits until it can start like any card (its dependencies, its edit, a breaker, a
   * red main, files reserved for an older card, a running card's files); the tick holds them all during a self-update
   * drain or offline. An entry leaves when its card starts, or when its deferral no longer holds: the card left Ready
   * (cancelled, blocked, back in the backlog, started elsewhere) or is gone, or its project was removed. A project whose
   * cards cannot be read keeps its entries. Returns the slots left.
   */
  async startQueued(
    this: Heart,
    projects: Project[],
    cardsBy: Map<string, Card[]>,
    slots: number,
  ): Promise<number> {
    const entries = this.biteQueue.list();
    if (entries.length === 0) return slots;
    let free = slots;
    for (const entry of entries) {
      const key = `${entry.project}/${entry.card}`;
      const project = projects.find((p) => p.slug === entry.project);
      if (!project || this.running.has(key)) {
        this.biteQueue.drop(entry.project, entry.card);
        continue;
      }
      if (this.diskLow || free <= 0) continue;
      const cards =
        cardsBy.get(entry.project) ??
        (await this.cards(project).catch((e: unknown) => {
          this.problem(e, `card list of ${entry.project} to start ${entry.card}, deferred by a bite`);
          return null;
        }));
      if (!cards) continue;
      const card = cards.find((c) => c.id === entry.card);
      if (card?.status !== "ready") {
        this.biteQueue.drop(entry.project, entry.card);
        continue;
      }
      // Ticks overlap: the entry may have started or been dropped during the await above.
      if (this.running.has(key) || !this.biteQueue.has(entry.project, entry.card)) continue;
      const eligible = this.economy.eligible(entry.project);
      const picked = this.pick(
        this.asPlanned(entry.project, cards),
        (c) => c.id === entry.card || eligible(c),
        (c) => c.id === entry.card,
        entry.source === "bite" ? entry.card : undefined,
      );
      if (!picked) continue;
      // A deferred named bite keeps its pass through its automatic retries, like one started at once (boros#1351).
      if (entry.source === "bite") this.grantBudgetPass(entry.project, entry.card);
      this.launch(project, picked);
      if (cardsBy.has(entry.project)) this.markStarted(cardsBy, entry.project, entry.card);
      free--;
    }
    return free;
  }

  /**
   * The cards to plan with: those a restart interrupted, waiting to resume in their run's status (HEART-22), are
   * planned as Ready cards, so they wait for files and reservations like any card that starts.
   */
  asPlanned(this: Heart, slug: string, cards: Card[]): Card[] {
    const resuming = new Set(this.resumeList());
    return cards.map((c) =>
      RESUMING.has(c.status) && resuming.has(`${slug}/${c.id}`) ? { ...c, status: "ready" as const } : c,
    );
  }

  /** Cards running work a restart would interrupt: every running card except those awaiting approval. */
  busyCards(this: Heart): string[] {
    return [...this.running.keys()].filter((key) => {
      const slash = key.indexOf("/");
      return !this.runner.awaitingApproval(key.slice(0, slash), key.slice(slash + 1));
    });
  }

  /**
   * After a restart, a card that was awaiting approval waits for it again, its pull request as it is; approving it
   * merges it.
   */
  resumeApproval(this: Heart, project: Project, card: Card): void {
    const key = `${project.slug}/${card.id}`;
    if (this.running.has(key)) return;
    const p = this.runner
      .resumeApproval(project, card)
      .catch((e) => this.problem(e, `${card.id}`))
      .finally(() => {
        this.running.delete(key);
        void this.tick().catch(() => {});
      });
    this.running.set(key, p);
  }

  launch(this: Heart, project: Project, picked: Card, express = false, degraded = false): void {
    const key = `${project.slug}/${picked.id}`;
    if (this.running.has(key) || this.editing.has(key)) return;
    // A long-term backlog card never starts, whichever path picked it (ADR 0109): only the user makes it Ready.
    // The pick may be older than the user's change (a promotion undone, the card parked): the stored card decides.
    const stored = this.cachedCard(project.slug, picked.id);
    if (isLongTerm(picked) || (stored && isLongTerm(stored))) return;
    // Every way a card starts passes here: a kill switch or an open breaker refuses it (HEART-36). A start in the one
    // slot of a degraded hold (boros#1424) passes the breaker, never the kill switch.
    const ready = picked.status === "ready" ? this.readyCached(project.slug) : [];
    if (
      degraded
        ? this.safety.killReason(project.slug) !== null
        : this.safetyHoldCard(picked, picked.status !== "ready", ready) !== null
    )
      return;
    // Nor does a spec-backed card before its spec is on the default branch, whichever path picked it (ADR 0036).
    if (picked.status === "ready" && this.specHold(picked) !== null) return;
    // A card starts: the project's idle stretch ends (boros#1424).
    idleLedgers.get(this)?.started(project.slug);
    if (picked.status === "ready") this.safety.started(project.slug, picked.id, picked, ready);
    // Started, by whatever path: it no longer waits in the bite queue (FIX-69).
    this.biteQueue.drop(project.slug, picked.id);
    if (express) this.express = key;
    this.urgent.delete(key);
    this.preempting.delete(key);
    this.scopeWaits.forget(project.slug, picked.id);
    const card = this.withLatestEdits(project.slug, picked);
    // Lease the write scope synchronously so the same tick cannot pick an overlapping card.
    this.d.db.run(
      "INSERT OR REPLACE INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
      project.slug,
      card.id,
      JSON.stringify(card.writeScope.map((w) => parseScope(w, card.repo))),
      this.now().toISOString(),
    );
    // Every way a card starts (tick, bite, resume, express) refreshes its write scope first (FIX-107).
    // A start on a runtime whose quota reading is unknown or expired reads it first, without a model call (boros#1300).
    const p = this.freshScope(project, card)
      .then(async (fresh) => {
        if (!fresh) return undefined;
        await this.readQuotasBeforeStart();
        return this.runner.run(project, fresh);
      })
      .catch((e) => this.problem(e, `${card.id}`))
      .finally(() => {
        this.running.delete(key);
        if (this.express === key) this.express = null;
        // A card finished: its slot is free for the next one.
        this.tickSoon();
      });
    this.running.set(key, p);
  }

  /** The list a card was picked from may be older than an edit saved since: the cache has the edited fields. */
  withLatestEdits(this: Heart, project: string, card: Card): Card {
    const row = this.d.db.get<{ json: string }>(
      "SELECT json FROM cards WHERE project = ? AND id = ?",
      project,
      card.id,
    );
    if (!row) return card;
    const { title, description, tokenBudget, priorityCritical } = JSON.parse(row.json) as Card;
    return { ...card, title, description, tokenBudget, priorityCritical };
  }

  /** Run CI on merge queue cards together on top of their repository's default branch (FIX-57). */
  async testCombined(this: Heart, slug: string, cards: QueueEntryView[]): Promise<Combined> {
    const project = this.projects.list().find((p) => p.slug === slug);
    if (!project) return { state: "untestable", why: `project ${slug} is not registered` };
    if (this.d.combinedCi === false) return { state: "untestable", why: "combined CI is off" };
    return await testCombined(
      {
        backend: this.d.backend,
        worktreesDir: this.d.paths.worktrees,
        branchOf: (p, card) => this.d.db.kvGet(`branch:${p}/${card}`),
        ...(this.d.checksPollMs !== undefined ? { pollMs: this.d.checksPollMs } : {}),
        ...(this.d.queueNoneGraceMs !== undefined ? { noneGraceMs: this.d.queueNoneGraceMs } : {}),
      },
      project,
      cards,
    );
  }

  /**
   * The user's answer to an approval batch, after one biometric confirmation: every kept card is approved and merges
   * through the queue; every dropped card goes back to Ready (or Cancelled) with the reason. Returns the cards that
   * were no longer waiting.
   */
  approveBatch(
    this: Heart,
    request: ApproveBatchRequest,
  ): { approved: string[]; dropped: string[]; gone: string[] } {
    const approved: string[] = [];
    const dropped: string[] = [];
    const gone: string[] = [];
    for (const d of request.drop) {
      const reason = d.reason?.trim() || "dropped by the user from the approval batch";
      if (this.runner.drop(d.project, d.card, d.to, reason)) dropped.push(`${d.project}/${d.card}`);
      else gone.push(`${d.project}/${d.card}`);
    }
    for (const a of request.approve) {
      if (this.runner.approve(a.project, a.card)) approved.push(`${a.project}/${a.card}`);
      else gone.push(`${a.project}/${a.card}`);
    }
    return { approved, dropped, gone };
  }

  async mergeLock<T>(this: Heart, fn: () => Promise<T>): Promise<T> {
    this.merging++;
    const next = this.mergeChain.then(fn, fn).finally(() => {
      this.merging--;
    });
    this.mergeChain = next.catch(() => {});
    return next;
  }

  signals(this: Heart): LoadSignals {
    if (this.d.signals) return this.d.signals();
    return {
      cpu: Math.min(1, (loadavg()[0] ?? 0) / Math.max(1, cpus().length)),
      memory: memoryInUse(),
      rateLimitedRecently: this.usage.rateLimitedRecently(),
      // A long merge queue lowers parallelism: more cards would only wait there (FIX-57).
      mergeQueue: this.queue.view().queue.length,
      freeDiskGb: freeDiskGb([this.d.paths.worktrees, tmpdir(), ...this.agentTempDirs]),
    };
  }

  /**
   * Work without GitHub up to the merge (boros#695, ADR 0089): the status line counts the local merge queue, and on
   * return the queued writes are reconciled with GitHub's cards before they are applied (set once); every tick, queued
   * cards stop waiting for dependencies that are over.
   */
  workWithoutGitHub(this: Heart): void {
    const queue = new LocalMergeQueue({
      get: (k) => this.d.db.kvGet(k),
      set: (k, v) => this.d.db.kvSet(k, v),
    });
    this.connectivity.followMergeQueue(() => queue.count());
    // A queued card waiting for a dependency added on GitHub opens its pull request once that card is over.
    queue.settleOnCards((slug) => this.cachedCards(slug));
    if (this.connectivity.resyncs()) return;
    const project = (slug: string) => this.projects.get(slug);
    this.connectivity.resyncWith((entries) =>
      resyncWrites(entries, {
        touched: () => queue.list().map((e) => ({ project: e.project, card: e.card })),
        // The version a queued rewrite was made from is the last one the heart read from GitHub.
        base: (slug, card) =>
          [...entries]
            .reverse()
            .flatMap((e) =>
              e.write.kind === "updateCard" &&
              e.write.project === slug &&
              e.write.card.id === card &&
              e.write.base
                ? [e.write.base]
                : [],
            )[0] ?? null,
        ours: (slug, card) => this.cachedCard(slug, card) ?? null,
        theirs: async (slug) => this.d.backend.listCards(project(slug)),
        pullRequestGone: async (slug, card) => {
          const n = savedPullRequestNumber(this.d.db.kvGet(`pr:${slug}/${card.id}`));
          if (n === null) return null;
          const state = await this.d.backend.pullRequestState(project(slug), card, n).catch(() => "open");
          return state === "closed" ? `its pull request #${n} was closed on GitHub` : null;
        },
        stop: (slug, card, why) => {
          queue.leave(slug, card);
          this.runner.cancel(slug, card, why);
        },
        stopAtSafePoint: (slug, card, why) => {
          queue.leave(slug, card);
          this.runner.cancel(slug, card, why);
        },
        refang: (slug, card, text) => {
          const fang = this.runner.fangOf(slug, card);
          if (fang)
            this.sessionMessage(
              slug,
              fang,
              `The card was edited on GitHub while boros was offline.\n\n${text}`,
            );
        },
        waitFor: (slug, card, deps) => queue.waitFor(slug, card, deps),
      }),
    );
  }

  /** boros's disk footprint by category (as of the janitor's last sweep) and the machine's free space. */
  diskStatus(this: Heart): string {
    return footprintLine(
      this.janitor.footprint(),
      this.d.settings.get().disk.budgetGb,
      this.signals().freeDiskGb ?? null,
    );
  }

  /** What the machine or a pending self-update stops, for the status and the head's status file; null when nothing. */
  machineStatus(this: Heart): string | null {
    const offline = this.connectivity.statusLine();
    const lines = [
      ...(offline ? [offline] : []),
      ...this.staleQuota(),
      ...this.quotaWaits(),
      ...(this.diskLow
        ? [`Machine: no new card starts while the ${this.diskLow}; running cards continue.`]
        : []),
      ...(this.updateStatus() ? [this.updateStatus()] : []),
    ];
    return lines.length > 0 ? lines.join("\n") : null;
  }

  /** Running cards that hold an agent slot: neither parked (their slot is free) nor in the express slot. */
  activeCount(this: Heart): number {
    const parked = new Set(this.runner.parkedCards().map((p) => `${p.project}/${p.card}`));
    // A card waiting for a CI incident to close only holds a pull request: its slot is free (FIX-97). A card waiting
    // for the user's approval holds none either (FIX-57): its work is done until it merges.
    return [...this.running.keys()].filter((k) => {
      if (parked.has(k) || k === this.express || this.ciHealth.waiting(k)) return false;
      const slash = k.indexOf("/");
      return !this.runner.awaitingApproval(k.slice(0, slash), k.slice(slash + 1));
    }).length;
  }

  /** Whether a critical fix (never another type: the slot is for bugs) runs in the express slot now (a parked one leaves it free). */
  expressBusy(this: Heart): boolean {
    const key = this.express;
    if (!key || !this.running.has(key)) return false;
    return !this.runner.parkedCards().some((p) => `${p.project}/${p.card}` === key);
  }

  /** Wake parked cards whose awaited cards have ended: each takes its slot back. */
  async resumeParked(this: Heart, projects: Project[], cardsBy: Map<string, Card[]>): Promise<void> {
    const slugs = new Set(this.runner.parkedCards().map((p) => p.project));
    for (const slug of slugs) {
      const project = projects.find((p) => p.slug === slug);
      if (!project) continue;
      const cards = cardsBy.get(slug) ?? (await this.cards(project).catch(() => null));
      if (cards) this.runner.resumeParked(slug, cards);
    }
  }

  /**
   * Fixes for a bug that blocks every card start before anything else, in the free slots; returns the slots left.
   * Those that are no longer ready leave the list.
   */
  startUrgent(this: Heart, projects: Project[], cardsBy: Map<string, Card[]>, slots: number): number {
    let left = slots;
    for (const key of [...this.urgent.keys()]) {
      const [slug, id] = key.split("/") as [string, string];
      const project = projects.find((p) => p.slug === slug);
      const cards = cardsBy.get(slug);
      if (!project) {
        this.urgent.delete(key);
        continue;
      }
      // A project that is not eating keeps its urgent fixes until it eats again.
      if (!cards) continue;
      if (cards.find((c) => c.id === id)?.status !== "ready" || this.running.has(key)) {
        this.urgent.delete(key);
        this.preempting.delete(key);
        continue;
      }
      if (left <= 0) continue;
      const eligible = this.dispatchable(slug);
      const picked = this.pick(cards, eligible, (c) => c.id === id);
      if (!picked) continue;
      this.launch(project, picked);
      this.markStarted(cardsBy, slug, id);
      left--;
    }
    return left;
  }

  /**
   * With every slot taken, one critical fix starts at once in the express slot. Only fixes: the slot exists to repair
   * a bug without waiting; a critical card of another type goes first in the queue but waits for a normal slot.
   */
  startExpress(this: Heart, projects: Project[], cardsBy: Map<string, Card[]>): void {
    if (this.diskLow || this.expressBusy()) return;
    for (const project of projects) {
      const cards = cardsBy.get(project.slug);
      if (!cards) continue;
      const eligible = this.dispatchable(project.slug);
      const card = this.pick(cards, eligible, isCriticalFix);
      if (!card) continue;
      this.launch(project, card, true);
      this.markStarted(cardsBy, project.slug, card.id);
      return;
    }
  }

  /**
   * An urgent fix that still cannot start (no free slot, the express slot taken) asks the lowest-priority running
   * card of its project to keep its work and yield its slot at its next turn boundary; that card resumes once the
   * fix has ended. A fix that waits for something else (a lease, a dependency) pauses nobody.
   */
  preemptForUrgent(this: Heart, cardsBy: Map<string, Card[]>): void {
    if (this.diskLow || !this.expressBusy()) return;
    const parked = new Set(this.runner.parkedCards().map((p) => `${p.project}/${p.card}`));
    for (const [key, finder] of this.urgent) {
      const [slug, id] = key.split("/") as [string, string];
      const cards = cardsBy.get(slug);
      if (!cards || this.running.has(key)) continue;
      // The card that found the bug parks and frees its own slot first: until then, nobody else is paused.
      if (this.running.has(finder) && !parked.has(finder)) continue;
      const asked = this.preempting.get(key);
      if (asked) {
        const [p, c] = asked.split("/") as [string, string];
        if (this.running.has(asked) && this.runner.pauseRequested(p, c)) continue;
      }
      const eligible = this.dispatchable(slug);
      if (!this.pick(cards, eligible, (c) => c.id === id)) continue;
      const candidates = this.runner
        .pausable()
        .filter((c) => c.project === slug && `${slug}/${c.id}` !== this.express);
      const victim = pickPreemptable(candidates, cards);
      if (!victim || !this.runner.requestPause(slug, victim.id, [id])) continue;
      this.preempting.set(key, `${slug}/${victim.id}`);
      quietNote(this, slug, `${victim.id} yields its slot to ${id}, a fix for a bug that blocks every card.`);
    }
  }

  markStarted(this: Heart, cardsBy: Map<string, Card[]>, slug: string, id: string): void {
    cardsBy.set(
      slug,
      (cardsBy.get(slug) ?? []).map((c) => (c.id === id ? { ...c, status: "in_progress" } : c)),
    );
  }

  /**
   * Drop merge queue entries whose card's run no longer goes on (FIX-57): cancelled, done, blocked or back in the
   * backlog, or Ready with no restart to resume it. A restart keeps the place of a card it resumes, and of a card
   * awaiting the user's approval. A project whose cards are not cached yet is left alone.
   */
  pruneQueue(this: Heart): void {
    const resuming = new Set(this.resumeList());
    const cardsOf = new Map<string, Card[]>();
    this.queue.prune((e) => {
      const k = `${e.project}/${e.card}`;
      if (this.running.has(k) || resuming.has(k)) return null;
      let cards = cardsOf.get(e.project);
      if (!cards) {
        cards = this.cachedCards(e.project);
        cardsOf.set(e.project, cards);
      }
      if (cards.length === 0) return null;
      const card = cards.find((c) => c.id === e.card);
      if (!card) return "its card is no longer on the board";
      if (QUEUE_LIVE.has(card.status)) return null;
      return card.status === "ready"
        ? "its run stopped before its merge; it joins again when it runs"
        : `its card is ${card.status.replace("_", " ")}`;
    });
  }

  runningIn(this: Heart, project: string): string[] {
    return [...this.running.keys()]
      .filter((k) => k.startsWith(`${project}/`))
      .map((k) => k.split("/")[1] as string);
  }

  /**
   * The feast state as it is now, without waiting for a tick or a restart's recovery (FIX-116): what the app asks for
   * when it reconnects. Before the first tick it shows the configured agent ceiling and no Always Feasting plan.
   */
  feastSnapshot(this: Heart, states?: ProjectFeastState[]): FeastState {
    const last = lastRounds.get(this);
    return this.economy.view(
      states ??
        this.economy.states(
          this.projects.list().map((p) => p.slug),
          () => false,
        ),
      (p) => this.runningIn(p),
      {
        running: this.running.size,
        allowed: last?.allowed ?? this.d.settings.get().scheduler.maxAgents,
        limitedBy: last?.limitedBy ?? null,
      },
      last?.plan ?? { startAt: null, reason: "" },
      this.feastUpdate(),
    );
  }

  /**
   * The control loop: the economy's stop/resume and Always Feasting, then fill free agent slots by fair share. The step
   * it is on is kept (tickSteps), so the health report and the stuck-update alert say where a tick hangs (FIX-240).
   */
  async tick(this: Heart): Promise<FeastState> {
    const steps = tickSteps(this);
    const id = steps.begin("wait for recovery");
    try {
      const feast = await this.tickRound((step) => steps.at(id, step));
      steps.end(id);
      return feast;
    } catch (e) {
      steps.end(id, e);
      throw e;
    }
  }

  /** One tick's work; `at` names each step as it starts. */
  async tickRound(this: Heart, at: (step: string) => void): Promise<FeastState> {
    if (this.recovering) await this.recovering;
    at("prepare");
    const retriesEnded = retriesOf(this).ended;
    // Cards a kill switch covers stop within the tick (HEART-36).
    this.safety.enforce();
    // The battery: on a low charge nothing starts and running cards pause, without touching any eat state (boros#1555).
    // Read before anything plans, so this tick's plan and its eats see the same hold.
    this.watchPower();
    const s = this.d.settings.get();
    // Before anything is dispatched: a tick late by more than two intervals (the machine slept, the loop stalled)
    // first reconciles leases nobody holds, and every tick resumes the quota wake-ups that came due (HEART-23).
    if (this.lateTick()) this.reconcileLeases();
    this.wakeDueQuota();
    // The merge queue looks again: main may be green again, or a wait after CI that did not run may be over (FIX-57).
    this.pruneQueue();
    this.queue.poke();
    // A window boros consumed whose stored reset time passed: usage.reset, once (HEART-53).
    this.usage.checkResets();
    // A plan changed in Settings clears that runtime's readings before anything plans on them.
    for (const runtime of RUNTIMES) this.usage.followPlan(runtime);
    const projects = this.projects.list();
    const slugs = projects.map((p) => p.slug);
    // GitHub's read budget down to the reserve kept for writes (FIX-181): the client refuses every read until its reset,
    // so nothing new starts, nothing reads GitHub for a start (held cards, retries, scope refreshes) and the cards
    // start again by themselves at the reset. Awaited only until the client is built.
    const github = this.d.github;
    at("github budget");
    if (github && !this.connectivity.followsBudget())
      await this.connectivity.followBudget(async () => (await github()).client.queue);
    this.workWithoutGitHub();
    const reserve = this.connectivity.readReserve(s.github.readReserve);
    const heldUntil = reserve?.toISOString() ?? null;
    this.systemEvents.recordChange(
      "budgetHold",
      heldUntil ?? "",
      {
        kind: "budget.hold_changed",
        project: "",
        card: null,
        actor: "heart",
        data: { until: heldUntil },
      },
      "",
    );
    // Offline (FIX-77): nothing new starts; held cards resume first once the connection is back.
    const offline = this.connectivity.isOffline();
    if (offline) {
      if (!this.offlineTicked) this.d.log?.warn(this.connectivity.statusLine() ?? "offline");
      this.offlineTicked = true;
    } else if (reserve) {
      this.offlineTicked = false;
    } else {
      this.offlineTicked = false;
      at("resume held cards");
      await this.resumeHeld();
      at("watch main");
      // Main's health first: a red main holds every new card, retries included (FIX-110).
      await this.watchMain(projects);
      // CI health reads GitHub: in the background, one probe at a time, so the tick never waits on it (FIX-97).
      if (!this.probingCi)
        this.probingCi = this.ciHealth
          .probe(projects)
          .catch((e) => this.problem(e, "CI probe"))
          .finally(() => {
            this.probingCi = null;
          });
      at("due retries");
      await this.startDueRetries(projects);
      // Incidents that waited for the operator's budget wake it once there is room (boros#1455).
      this.operator.drain();
      // The operator's schedule of analyses (HEART-83): each built-in type starts once its cadence has passed.
      try {
        runScheduledAnalyses(this, projects);
      } catch (e) {
        this.problem(e, "scheduled analyses");
      }
      // Blocked cards with no automatic retry left climb the escalation ladder, in the background (FIX-61); the
      // operator diagnoses the ones it owns first, in that same pass, before the ladder's rewrite (boros#1455).
      void this.autopilot.climb(projects, (p) => this.diagnosedCards(p));
      // The sweep ledger's items become sweep cards per area (HEART-125), in the background.
      this.sweepLedgers(projects);
    }
    this.resumeMigrations(projects);
    at("read quotas");
    await this.readQuotas(false);
    const plan = this.economy.assess(slugs, this.running.size, (p) => this.runningIn(p).length > 0);

    // A project whose cards cannot be read is left out, never read as empty: what waits on its cards (cards a
    // restart interrupted, urgent fixes) is kept for a later tick, and resumeRecovered reads it again and reports.
    const cardsBy = new Map<string, Card[]>();
    for (const p of projects) {
      if (!this.economy.hungry(p.slug)) continue;
      at(`read cards of ${p.slug}`);
      // Offline, within offlineStartHours, the cards are the card cache's (boros#695).
      const cards = await this.cards(p).catch(() =>
        offline && this.connectivity.startsAllowed(s.github.offlineStartHours)
          ? this.cachedCards(p.slug)
          : null,
      );
      if (!cards) continue;
      cardsBy.set(p.slug, cards);
      if (reserve) continue;
      // Backlog cards a Ready card needs, and the next wave once this one is nearly done, become Ready (HEART-148).
      at(`promote backlog of ${p.slug}`);
      if (!offline && (await this.promoteBacklog(p, cards))) {
        const fresh = await this.cards(p).catch(() => null);
        if (fresh) cardsBy.set(p.slug, fresh);
      }
      // Write scopes follow the code (FIX-107), in the background: a refresh that reads a long history never holds
      // up the tick (FIX-117). A changed scope wakes the loop; a starting card is refreshed first (launch).
      this.refreshScopesInBackground(p, cardsBy.get(p.slug) ?? cards);
    }
    const startableIn = (slug: string) =>
      this.pick(cardsBy.get(slug) ?? [], this.dispatchable(slug)) !== undefined;
    const states = this.economy.states(slugs, startableIn);

    const runnableIn = (slug: string, cards: Card[]) => {
      const eligible = this.dispatchable(slug);
      const unproduced = unproducedContracts(cards);
      return (c: Card) =>
        !isHeartCard(c) &&
        !unproduced.has(c.id) &&
        this.specHold(c) === null &&
        !this.scopePending(c.project, c.id) &&
        !this.splitHeld(c.project, c) &&
        eligible(c);
    };
    const startable = states
      .filter((x) => x.eating)
      .reduce((sum, x) => {
        const cards = cardsBy.get(x.project) ?? [];
        return (
          sum +
          pickBatch(this.schedulingInput(cards), s.scheduler.maxAgents, runnableIn(x.project, cards)).length
        );
      }, 0);
    // Parked cards wait with their slots free; those whose awaited cards ended take theirs back first.
    at("resume parked cards");
    await this.resumeParked(projects, cardsBy);
    at("plan starts");
    const active = this.activeCount();
    const signals = this.signals();
    // Cards a restart interrupted can start whether or not their project eats: they count as startable too (an
    // eating project's may be counted twice, which only raises a ceiling maxAgents still caps).
    const decision = decideParallelism(
      active,
      startable + this.resumeList().length + this.biteQueue.list().length,
      signals,
      s.scheduler,
    );
    const diskLow = diskLimit(signals.freeDiskGb, s.scheduler.minFreeDiskGb);
    if (diskLow && !this.diskLow) {
      this.machineProblem("ENOSPC", "scheduler", `No new card starts: ${diskLow}.`, "disk.low");
      // Clean what can go now rather than within the hour (principle 7).
      void this.sweepDisk();
    }
    this.diskLow = diskLow;

    // A self-update is due: nothing new starts, so the running work drains and the heart restarts on the new code.
    this.updater.limitWait(s.scheduler.updateMaxWaitMinutes * 60_000);
    // Offline, new cards still start from the card cache for offlineStartHours (boros#695); past it, only the cards
    // under way continue.
    const noStarts = offline && !this.connectivity.startsAllowed(s.github.offlineStartHours);
    const battery = this.batteryHold();
    const holding = noStarts || reserve !== null || this.updater.holding() || battery !== null;
    // Free slots still take eating projects' cards expected to end before the drain's deadline and writing no file a
    // running card writes (backfill, FIX-75).
    const drain =
      holding && !offline && reserve === null && !diskLow && battery === null ? this.updater.drain() : null;
    const memo = new Map<string, RunSample[]>();
    const fits = (c: Card) =>
      drain === null || (!this.overlapsRunning(c) && this.fitsBefore(c, drain.deadline, memo));
    // A red main's fix starts before anything else, whatever the slots and the write-scope rules (FIX-110).
    if (!holding && !diskLow) this.startMainFixes(projects, cardsBy);
    // Cards a restart interrupted take the free slots before anything new starts. A full merge queue does not hold
    // them: its entries are often those very cards, which only resuming lets merge (FIX-247).
    at("resume interrupted cards");
    const resumeSlots = holding
      ? 0
      : decideParallelism(active, this.resumeList().length, signals, s.scheduler, { resuming: true })
          .allowed - active;
    const resumed = holding ? 0 : resumeSlots - (await this.resumeRecovered(projects, cardsBy, resumeSlots));
    // Then the cards bites deferred, in their order, ahead of the eat's next pick (FIX-69).
    at("start queued bites");
    const free = holding ? 0 : await this.startQueued(projects, cardsBy, decision.allowed - active - resumed);
    at("start cards");
    let slots = drain
      ? Math.max(0, decision.allowed - active)
      : holding
        ? 0
        : this.startUrgent(projects, cardsBy, free);
    // Features the error budget held for a non-feature card, and those it let run (boros#1399), by project.
    const budgetRounds = new Map<string, { yielded: Set<string>; ran: Set<string> }>();
    while (slots > 0) {
      const slug = this.economy.next(states);
      if (!slug) break;
      const st = states.find((x) => x.project === slug);
      const eligible = this.dispatchable(slug);
      const picked = this.pickPlan(cardsBy.get(slug) ?? [], (c) => eligible(c) && fits(c));
      const card = picked.picked[0];
      if (!st) break;
      if (picked.budgetHeld.size > 0 || picked.budgetRan.length > 0) {
        const round = budgetRounds.get(slug) ?? { yielded: new Set<string>(), ran: new Set<string>() };
        for (const [id, held] of picked.budgetHeld) if (held.kind === "yield") round.yielded.add(id);
        if (card && picked.budgetRan.includes(card.id)) round.ran.add(card.id);
        budgetRounds.set(slug, round);
      }
      if (!card) {
        st.hasStartable = false;
        continue;
      }
      const project = projects.find((p) => p.slug === slug) as Project;
      this.launch(project, card);
      if (drain) this.noteBackfill(project, card, drain.deadline);
      this.markStarted(cardsBy, slug, card.id);
      // An eat paused for quota tries one card per interval.
      this.economy.probed(slug);
      st.eating = this.economy.hungry(slug);
      st.cost += 0.000001; // avoid starving others within the same tick
      st.hasStartable = st.eating && startableIn(slug);
      slots--;
    }
    this.economy.endProbes();
    // A hold nothing is fixing degrades to one slot (boros#1424): the first card it alone holds starts.
    const eatingNow = states.filter((x) => x.eating).map((x) => x.project);
    if (!holding && !diskLow) this.startDegraded(projects, cardsBy, eatingNow, Math.max(0, slots));
    // Features count once per burn (boros#1399): one that yielded and then took a later slot of this tick never
    // waited. A project whose budget no longer burns forgets its record.
    for (const slug of slugs) {
      const round = budgetRounds.get(slug) ?? { yielded: new Set<string>(), ran: new Set<string>() };
      for (const id of round.ran) round.yielded.delete(id);
      this.budgetYieldRound(slug, round);
    }
    // One scheduling round: the cards still waiting for a write scope count it, and age (FIX-87).
    if (!holding)
      for (const st of states.filter((x) => x.eating)) {
        // Cards a restart interrupted wait for their files like Ready ones, and age with them.
        const cards = this.asPlanned(st.project, cardsBy.get(st.project) ?? []);
        const plan = planBatch(
          this.schedulingInput(cards),
          s.scheduler.maxAgents,
          runnableIn(st.project, cards),
        );
        this.scopeWaits.round(st.project, plan.waiting);
        this.reservationRound(st.project, plan);
      }
    if (!holding) {
      this.startExpress(projects, cardsBy);
      this.preemptForUrgent(cardsBy);
      // A lessons pull request is a card start like any other: only where the economy allows one.
      if (!diskLow)
        this.lessons.publishDue(
          (c) =>
            this.economy.hungry(c.project) &&
            this.dispatchable(c.project)(c) &&
            // A lessons pull request only needs CI: it waits while a CI incident pauses the project (FIX-97).
            !this.ciHealth.paused(c.project),
        );
    }

    // The detector registry (HEART-129): cards in progress, in review or merging with no progress event climb the
    // supervision ladder (FIX-189, offline it waits); Ready cards, quota available and nothing running in an eating
    // project start one or file the bug (FIX-189); open breakers; then the system-level signals of the event log.
    // An open breaker whose diagnosis is due reads main and acts, in the background (FIX-249).
    diagnoseBreakers(this, projects);
    at("detectors");
    this.watchIdleWithWork();
    const resumesBefore = this.resumeList().length;
    const pass = this.detect({
      projects,
      cardsBy,
      holding: holding || diskLow !== null,
      online: !offline && reserve === null,
      load: signals,
    });
    // One open problem is one incident, resolved once its detector stayed quiet long enough (HEART-98).
    this.trackIncidents(pass);
    // A card the stall watch killed and resumed starts again in this tick, as it did when the watch ran before the
    // starts.
    const resumes = this.resumeList().length;
    if (!holding && !diskLow && resumes > resumesBefore) {
      const busy = this.activeCount();
      await this.resumeRecovered(
        projects,
        cardsBy,
        decideParallelism(busy, resumes, signals, s.scheduler, { resuming: true }).allowed - busy,
      );
    }

    // A project held by a kill switch or an open breaker keeps its eat: its cards start once the hold ends (HEART-36).
    // So does one with a Ready card whose write scope the judge decides or a replan splits (FIX-170).
    // Never for a Ready card a long-term backlog card holds: it waits for the user, and keeps no eat (ADR 0109).
    const scopePendingIn = (p: string) => {
      const cards = cardsBy.get(p) ?? [];
      const parked = heldByLongTerm(cards);
      return cards.some((c) => c.status === "ready" && !parked.has(c.id) && this.scopePending(p, c.id));
    };
    // And one with a blocked card waiting for its automatic retry (FIX-207): idle, nothing would start it once Ready.
    // An overlapping tick's retry counts while it is being prepared, and one that ended during this tick, whose Ready
    // card this tick's lists may miss, leaves the end to the next tick.
    const retries = retriesOf(this);
    const retryPendingIn = (p: string) =>
      retries.ended !== retriesEnded ||
      [...retries.preparing].some((key) => key.startsWith(`${p}/`)) ||
      (cardsBy.get(p) ?? []).some((c) => c.status === "blocked" && this.recovery.pending(p, c.id));
    // And one with a Ready phase card whose dependencies are done but whose spec the clone does not show yet (ADR 0036):
    // the gate checks again, and nothing else would start it once it is there.
    const specPendingIn = (p: string) => {
      const cards = cardsBy.get(p) ?? [];
      const resolve = dependencyResolver(cards);
      return cards.some(
        (c) =>
          c.status === "ready" &&
          this.specHold(c) !== null &&
          dependencyIds(resolve, c).every((id) => cards.find((d) => d.id === id)?.status === "done"),
      );
    };
    this.economy.finish(
      slugs,
      (p) =>
        this.runningIn(p).length > 0 ||
        this.safety.holdsEat(p) ||
        // The battery hold keeps every eat: its cards start once AC power returns (boros#1555).
        battery !== null ||
        scopePendingIn(p) ||
        retryPendingIn(p) ||
        specPendingIn(p) ||
        // A near-term card being planned becomes Ready when its session ends: the eat waits for it (boros#1558).
        this.pullsRunning(p),
      states,
      // Ready cards held only until a known time (a breaker's half-open try, a quota wake-up) keep the eat (boros#1424).
      (p) => this.heldUntil(p, cardsBy.get(p) ?? []),
    );
    at("interviews");
    this.continuePausedInterviews();
    this.continuePausedHeads();
    // lick all opens the next interviews once a slot is free and the session window allows it (ADR 0030).
    if (!holding) await this.interviews.pumpAll();
    at("digest");
    // A grooming run in progress finishes before the digests go out: they are sent at a later tick (ADR 0104).
    if (!this.grooming.holdsDigest()) await this.digest.maybeSend().catch((e) => this.problem(e, "digest"));
    // Nightly grooming (HEART-33): the first tick inside the sleep period grooms each project once, in the background.
    // After the digest's step, so the digest has seen the sleep period before a run holds it. Offline or under GitHub's
    // read reserve no run starts, but a project the kill switch or a breaker covers still gets its note (boros#1190).
    try {
      this.grooming.tick(!offline && !reserve);
    } catch (e) {
      this.problem(e, "nightly grooming");
    }
    lastRounds.set(this, { allowed: decision.allowed, limitedBy: decision.limitedBy, plan });
    const feast = this.feastSnapshot(states);
    this.hub.publish({ type: "feast.updated", feast });
    // Before the self-update, which may take minutes: the report says "updating" meanwhile.
    this.lastTickAt = this.now();
    at("self-update");
    if (!offline) await this.updater.maybeUpdate().catch((e) => this.problem(e, "self-update"));
    // A due release starts in the background: its CI wait never holds the tick (ADR 0042).
    // The global kill switch: no release reaches GitHub either (HEART-36).
    if (!offline && this.safety.killReason(null) === null) this.releases?.maybeRelease();
    return feast;
  }

  /**
   * Promotes the backlog cards boros starts by itself (HEART-148, ADR 0073): the backlog dependencies of Ready cards,
   * transitively, and the next near-term wave once the lowest milestone is nearly done, until none is left (ADR 0110);
   * never a long-term card
   * (ADR 0109), whose Ready dependents are told to the head once instead. Each goes through the
   * head's promote_card (scope cap, risk, audit in the digest) and gets a comment saying why. A near-term card without
   * a write scope or criteria is pulled instead (boros#1558, heart/backlog-pull.ts): its own session plans it, or
   * interviews it in autonomous mode, and promotes it. A dependency cycle and a card that cannot be promoted are told
   * to the head once. Whether anything was promoted.
   */
  async promoteBacklog(this: Heart, project: Project, cards: Card[]): Promise<boolean> {
    const runs = promotionsOf(this);
    if (runs.busy.has(project.slug)) return false;
    // What the near-term pulls became first (boros#1558): a parked pull holds no wave and is not promoted.
    await this.followPulls(project, cards);
    const plan = planPromotions(
      cards,
      this.d.settings.get().scheduler.wavePromoteAt,
      this.parkedPulls(project.slug),
    );
    const once = (key: string, text: string): void => {
      if (runs.told.has(key)) return;
      runs.told.add(key);
      this.d.log?.warn(`${project.slug}: ${text}`);
      quietNote(this, project.slug, text);
    };
    for (const cycle of plan.cycles)
      once(
        `${project.slug}/cycle/${cycle.join(",")}`,
        `Backlog cards ${[...cycle, cycle[0]].join(" → ")} depend on one another in a cycle: boros promotes none of them. Break the cycle with update_card.`,
      );
    // A Ready card a long-term backlog card holds waits for the user (ADR 0109): said once per card and dependency.
    for (const hold of longTermHolds(cards))
      once(`${project.slug}/long-term/${hold.card}/${hold.dependency}`, longTermReason(hold));
    if (plan.promotions.length === 0) return false;
    runs.busy.add(project.slug);
    let promoted = false;
    try {
      const cap = this.d.settings.get().scheduler.scopeCap;
      for (const planned of plan.promotions) {
        // The plan is older than every await of this loop: the user may have parked the card long-term, or one on
        // its way to the Ready card that needs it, since (ADR 0109). The stored cards decide.
        const p = this.stillDue(project.slug, planned);
        if (!p) continue;
        const c = p.card;
        // A near-term card without a write scope or criteria is planned by its own session first (boros#1558): it checks
        // the card against main and the other cards, plans it and promotes it, or interviews it in autonomous mode.
        if (needsPlanning(c)) {
          this.pullBacklogCard(project, p, promotionReason(p));
          continue;
        }
        // A card above the cap cannot be promoted as it is (FIX-225): a replan session splits it into chained pieces
        // under the cap, in the background (it never holds up the tick, FIX-97). The next tick promotes the first
        // piece, the others, Ready, follow it by dependsOn. A failed split is told once and not tried again while the
        // card's scope is the same.
        if (overCap(c.writeScope, cap)) {
          // A spec-backed card is never replanned: its issue stores no write scope, so GitHub rebuilds every piece with
          // the whole spec phase's scope and the split is lost. Tell the head once to split the spec phase instead.
          if (c.spec) {
            once(
              `${project.slug}/spec-over-cap/${c.id}/${JSON.stringify(c.writeScope)}`,
              `${c.id} cannot be promoted by boros (${promotionReason(p)}): its write scope is above scheduler.scopeCap and it is backed by a spec, which boros does not split (its pieces would read back with the whole phase's scope). Split its phase in the spec's tasks.md and re-plan the cards.`,
            );
            continue;
          }
          const key = `${project.slug}/split/${c.id}/${JSON.stringify(c.writeScope)}`;
          if (runs.told.has(key) || runs.splitting.has(key)) continue;
          runs.splitting.add(key);
          void this.replan(project, c, capReason(c, cap))
            .then((r) => {
              // Parked long-term while it was being split: nothing failed, and nothing is promoted (ADR 0109).
              const now = this.cachedCard(project.slug, c.id);
              if (now && isLongTerm(now)) return;
              if (!r.ok || !r.pieces[0]) {
                runs.told.add(key);
                const text = `${c.id} cannot be promoted by boros (${promotionReason(p)}): its write scope is above scheduler.scopeCap and the split failed (${r.ok ? "no piece" : r.reason}). Split it with update_card or promote_card.`;
                this.d.log?.warn(`${project.slug}: ${text}`);
                quietNote(this, project.slug, text);
              }
            })
            .finally(() => {
              runs.splitting.delete(key);
              this.wake();
            });
          continue;
        }
        const action = HeadAction.safeParse({
          action: "promote_card",
          card: c.id,
          fields: {
            writeScope: c.writeScope,
            acceptance: c.acceptance,
            tokenBudget: c.tokenBudget,
            risk: c.risk,
          },
        });
        if (!action.success) {
          once(
            `${project.slug}/refused/${c.id}`,
            `${c.id} cannot be promoted by boros (${promotionReason(p)}): ${action.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}. Plan it with promote_card.`,
          );
          continue;
        }
        try {
          await this.executeNow(project.slug, action.data, undefined, new Map());
        } catch (e) {
          once(
            `${project.slug}/refused/${c.id}`,
            `${c.id} cannot be promoted by boros (${promotionReason(p)}): ${e instanceof Error ? e.message : String(e)}`,
          );
          continue;
        }
        promoted = true;
        await this.backend
          .comment(project, c, `### Why boros promoted this card\n\n${promotionReason(p)}`)
          .catch((e) => this.problem(e, `commenting on ${c.id}'s promotion`));
      }
    } finally {
      runs.busy.delete(project.slug);
    }
    return promoted;
  }

  /**
   * A planned promotion as the stored cards have it now, or null when it is no longer due: the card left the backlog
   * or was parked long-term, or (a dependency promotion) no Ready card reaches it any more without passing a
   * long-term card (ADR 0109).
   */
  stillDue(this: Heart, slug: string, planned: Promotion): Promotion | null {
    const cards = this.cachedCards(slug);
    const card = cards.find((c) => c.id === planned.card.id);
    if (card?.status !== "backlog" || isLongTerm(card)) return null;
    if (planned.neededBy === undefined) return { ...planned, card };
    // Still needed by a Ready card; the plan's own reason (the Ready card the chain started from) is kept.
    const needed = dependencyPromotions(cards).promotions.some((p) => p.card.id === card.id);
    return needed ? { ...planned, card } : null;
  }

  /** Whether an automatic retry of the card was claimed and is being prepared now (its card is still blocked). */
  retryPreparing(this: Heart, project: string, card: string): boolean {
    return retriesOf(this).preparing.has(`${project}/${card}`);
  }

  /**
   * Blocked cards whose automatic retry is due go back to Ready and continue on their branch with the cause in their
   * retry brief (ADR 0040). The tick polls the stored due times: no timer outlives a tick.
   */
  async startDueRetries(this: Heart, projects: Project[]): Promise<void> {
    for (const due of this.recovery.due()) {
      const project = projects.find((p) => p.slug === due.project);
      const key = `${due.project}/${due.card}`;
      let claimed = false;
      try {
        if (!project) {
          this.recovery.clearPending(due.project, due.card, "its project is no longer registered");
          continue;
        }
        if (this.running.has(`${project.slug}/${due.card}`)) continue;
        // A retry for CI would only run CI against the incident: it stays due until the incident closes (FIX-97).
        if (CI_CAUSES.has(due.cause) && this.ciHealth.paused(project.slug, due.card)) continue;
        const card = (await this.cards(project)).find((c) => c.id === due.card);
        // Ticks overlap, each with its own due list: another may have taken this retry during an await. No await
        // may come between this check and clearPending below, which claims it (FIX-191).
        if (this.recovery.get(project.slug, due.card)?.dueAt !== due.dueAt) continue;
        if (card?.status !== "blocked") {
          // Retried, cancelled or finished meanwhile: nothing is left to retry.
          if (!card || card.status === "done" || card.status === "cancelled")
            this.recovery.drop(project.slug, due.card);
          else this.recovery.clearPending(project.slug, due.card);
          continue;
        }
        // Main is red: the retry waits for it to be green, its due time kept (FIX-110).
        if (this.mainHold(project.slug, card)) continue;
        const n = due.attempts[due.cause] ?? 1;
        // Cleared first: a failure below must not retry it on every tick.
        this.recovery.clearPending(project.slug, card.id);
        // The stop's history says when the card ran again (HEART-163).
        this.recovery.resumed(project.slug, card.id);
        retriesOf(this).preparing.add(key);
        claimed = true;
        await this.runner.prepareRetry(
          project,
          card,
          due.note === FREE_RETRY
            ? `Retried without spending an attempt: main was red when it stopped for \`${due.cause}\`, and is green again (FIX-110).`
            : `Automatic retry ${n} for cause \`${due.cause}\` (ADR 0040).`,
          "branch",
          { cause: due.cause, blocked: due.reason },
        );
        // Preparing is slow (a fetch, a comment): the card may have been cancelled or taken back meanwhile. A dropped
        // recovery says so even while that status change is still on its way to the cache.
        const latest = (await this.cards(project)).find((c) => c.id === card.id);
        if (latest?.status !== "blocked" || !this.recovery.get(project.slug, card.id)) continue;
        await this.setCardStatus(project, latest, "ready");
      } catch (e) {
        this.recovery.clearPending(
          due.project,
          due.card,
          `the automatic retry failed: ${String(e).slice(0, 200)}`,
        );
        this.problem(e, `retrying ${due.card} automatically`);
      } finally {
        if (claimed) {
          retriesOf(this).preparing.delete(key);
          retriesOf(this).ended++;
        }
      }
    }
  }

  /** Whether this tick comes more than two intervals after the last one. */
  lateTick(this: Heart): boolean {
    return this.lastTickAt !== null && this.now().getTime() - this.lastTickAt.getTime() > 2 * this.tickMs;
  }

  /** Whether a lease's card is one the heart runs itself, by its id or any alias it has had (ADR 0035). */
  leaseOfHeartCard(this: Heart, project: string, id: string): boolean {
    if (isHeartCard({ id })) return true;
    return this.d.db
      .all<{ alias: string }>("SELECT alias FROM card_aliases WHERE project = ? AND id = ?", project, id)
      .some((row) => isHeartCard({ id, alias: row.alias }));
  }

  /**
   * Release the leases no work of this process holds: not a running card's (or one awaiting approval), nor an
   * adoption's, a lessons card's or a rescue's, which hold their own. Returns the keys released.
   */
  reconcileLeases(this: Heart): string[] {
    const released: string[] = [];
    for (const l of this.d.db.all<{ project: string; card_id: string }>(
      "SELECT project, card_id FROM leases",
    )) {
      const key = `${l.project}/${l.card_id}`;
      if (this.running.has(key) || this.leaseOfHeartCard(l.project, l.card_id)) continue;
      this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", l.project, l.card_id);
      released.push(key);
    }
    if (released.length > 0)
      this.d.log?.warn(`late tick: released leases nothing holds (${released.join(", ")})`);
    return released;
  }

  /**
   * Resume every quota wake-up that is due, each taken by compare-and-set so no other heart resumes it too: a card
   * waiting in this process resends its message; a card out of the runner (parked, or a restart came between) is
   * started first by this tick, ahead of new cards and whether or not its project eats. Returns the keys resumed.
   */
  wakeDueQuota(this: Heart): string[] {
    const woken = this.runner.wakeDueQuota();
    for (const w of this.wakeups.due(this.now())) {
      const key = `${w.project}/${w.card}`;
      // Its run is in this process: it takes its own wake-up.
      if (this.running.has(key)) continue;
      if (!this.wakeups.consume(w.project, w.card, this.now())) continue;
      const card = this.cachedCard(w.project, w.card);
      // A card a restart interrupted keeps its status while it waits (HEART-22).
      if (card?.status !== "ready" && !(card && RESUMING.has(card.status))) {
        // Cancelled, finished or moved meanwhile: nothing waits for the quota any more.
        this.wakeups.clear(w.project, w.card);
        continue;
      }
      this.rememberResume(key);
      woken.push(key);
    }
    return woken;
  }

  /** One line per card waiting for a quota reset, for the status files. */
  quotaWaits(this: Heart): string[] {
    return this.wakeups
      .pending()
      .map(
        (w) =>
          `Quota: ${w.card} of ${w.project} waits for the quota reset (${w.runtime ?? "its runtime"}, ${w.window} window) until ${w.wakeAt}${w.parked ? "; parked in Ready, its lease and slot free" : ""}.`,
      );
  }
}
