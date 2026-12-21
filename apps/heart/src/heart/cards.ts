import { existsSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  type BoardCard,
  type Card,
  type CardDetails,
  type CardHistory,
  type CardMigration,
  type CardModelResponse,
  type CardStatus,
  Effort,
  type HistoryAttempt,
  isLegacyCardId,
  type ModelCatalogueResponse,
  type ModelOverride,
  normalizeCardPriority,
  type Project,
  RUNTIMES,
} from "@boros/shared";
import { cardHistory } from "../attempts/history";
import { Git } from "../git";
import type { Heart } from "../heart";
import { blockedWhy } from "../pipeline/recovery";
import { infraRerunOf } from "../pipeline/runner/ci-gate";
import { loopOf } from "../pipeline/runner/loop-guard";
import { worktreeFolder } from "../provisioning/worktrees";
import type { CardVersions } from "../reconcile/cached-backend";
import { parseScope } from "../scheduler/scope";
import { recordStatusChange } from "../timeline/record";
import { maskSecrets } from "../transcripts/mask";
import { cardWaiting } from "./card-waiting";
import { LESSONS, listedKey } from "./support";

/** The card cache and card status changes: what the tick reads and every write goes through. */
export class HeartCards {
  /**
   * The last status boros cached for a card, or null when it does not know it. An old `AREA-N` id finds the card it is
   * the alias of (ADR 0035).
   */
  cachedCard(this: Heart, project: string, id: string): Card | null {
    const row =
      this.d.db.get<{ json: string }>("SELECT json FROM cards WHERE project = ? AND id = ?", project, id) ??
      (isLegacyCardId(id)
        ? this.d.db.get<{ json: string }>(
            "SELECT json FROM cards WHERE project = ? AND (id = ? OR json_extract(json, '$.alias') = ?)",
            project,
            this.cardAliases.idOf(project, id) ?? id,
            id,
          )
        : undefined);
    return row ? cachedJson(row.json) : null;
  }

  // ---------- projects ----------

  /**
   * A project's cards from the local cache, reconciled with GitHub first when its interval has passed or boros
   * changed one of them (HEART-54). A failed reconcile keeps the last cache and is reported.
   */
  async cards(this: Heart, project: Project): Promise<Card[]> {
    await this.reconciler.refresh(project);
    return this.cachedCards(project.slug);
  }

  /**
   * The board's cards (FIX-59): the cache as it is, at once, with any due reconcile running behind the answer; what
   * it changes reaches the open board as `card.updated`. Only a project never listed yet waits for GitHub, and
   * fails when that listing did, so an unknown board is never answered as an empty one.
   */
  async boardCards(this: Heart, project: Project): Promise<Card[]> {
    const listed = () => this.d.db.kvGet(listedKey(project.slug)) !== null;
    const known = listed() || this.cachedCards(project.slug).length > 0;
    const refresh = this.reconciler.refresh(project);
    if (known) {
      void refresh.catch((e) => this.problem(e, `card reconcile of ${project.slug}`));
      return this.cachedCards(project.slug);
    }
    await refresh;
    const cards = this.cachedCards(project.slug);
    if (cards.length === 0 && !listed())
      throw new Error(`${project.slug}'s cards could not be listed on GitHub yet; boros will try again`);
    return cards;
  }

  /**
   * The board's cards with what the board shows besides storage (FIX-69): each queued Ready card's place in the queue
   * of cards waiting to start, and why it waits (the cards bites deferred first, in their order, then the scheduler's
   * queue); when each done or cancelled card was merged or closed, if its status change was recorded; and whether
   * a fang or chew session ever worked on the card (HEART-146).
   */
  async boardView(this: Heart, project: Project): Promise<BoardCard[]> {
    return this.boardViewOf(project, await this.boardCards(project));
  }

  /**
   * `boardView` of cards already read: it asks GitHub nothing and records no listing, so what reacts to a listing
   * (a pinned goal, boros#797) reads the cache through it.
   */
  boardViewOf(this: Heart, project: Project, cards: Card[]): BoardCard[] {
    const ready = new Set(cards.filter((c) => c.status === "ready").map((c) => c.id));
    // The cards bites deferred come first, in their order, then the scheduler's queue: with no deferred bite the
    // positions are the ones `boros status` lists (UI-47).
    const places = new Map<string, NonNullable<Card["startQueue"]>>();
    for (const e of this.biteQueue.list(project.slug))
      if (ready.has(e.card) && !places.has(e.card))
        places.set(e.card, { position: places.size + 1, reason: e.reason });
    for (const line of this.queueOf(project.slug, cards))
      if (ready.has(line.card) && !places.has(line.card))
        places.set(line.card, {
          position: places.size + 1,
          reason: this.scopeWaits.reason(project.slug, line.card) ?? line.reason,
        });
    const first = [...places].sort((a, b) => a[1].position - b[1].position)[0]?.[0];
    const hold = first ? this.readyHold(project.slug, cards, first) : null;
    const doneAt = this.doneTimes(project.slug);
    const ran = this.cardsThatRan(project.slug);
    const attempts = this.latestAttempts(project.slug);
    const lastMessages = this.lastMessageTimes(project.slug);
    const diagnosis = this.safety.breakers.diagnosis(project.slug);
    const breaker =
      diagnosis && (diagnosis.kind === "same_test" || diagnosis.kind === "main_red")
        ? { ...diagnosis, cards: this.safety.breakers.counted(project.slug) }
        : null;
    return cards.map((c) => {
      const place = c.status === "ready" ? places.get(c.id) : undefined;
      const done = c.status === "done" || c.status === "cancelled" ? doneAt.get(c.id) : undefined;
      const attempt = attempts.get(c.id);
      const note =
        attempt && c.status !== "done" && c.status !== "cancelled"
          ? this.attemptNote(project.slug, c, attempt)
          : null;
      const running = c.status === "in_progress" || c.status === "review";
      const lastAt = lastMessages.get(c.id) ?? attempt?.startedAt;
      const kept = loopOf(this.d.db, project.slug, c.id);
      // A blocked loop names the block only while the card is blocked for it: a retry may block for another cause.
      const loop =
        kept?.blocked && this.recovery.get(project.slug, c.id)?.cause !== "no_progress_loop" ? null : kept;
      const waiting =
        running || c.status === "merging" || (c.status === "blocked" && loop?.blocked)
          ? cardWaiting({
              card: c,
              now: this.now().getTime(),
              progressAt: lastAt ? Date.parse(lastAt) : null,
              wait: this.cardWait(project.slug, c),
              breaker,
              infraRerun: infraRerunOf(this.d.db, project.slug, c.id),
              loop,
            })
          : null;
      return {
        ...c,
        ...(waiting ? { waiting } : {}),
        ...(place ? { startQueue: place } : {}),
        ...(hold && c.status === "ready" ? { startHold: hold } : {}),
        ...(done ? { doneAt: done } : {}),
        ...(ran.has(c.id) ? { hasRun: true } : {}),
        ...(attempt ? { attemptCount: attempt.n } : {}),
        ...(note ? { attemptNote: note } : {}),
        ...(running && attempt?.open ? { attemptStartedAt: attempt.startedAt } : {}),
      };
    });
  }

  /**
   * Why the Ready cards are not starting now, in words, or null when they are: a hold the tick also makes (quota,
   * main red, offline, an update), or every agent slot taken (UI-47).
   */
  readyHold(this: Heart, slug: string, cards: Card[], firstId: string): string | null {
    const card = cards.find((c) => c.id === firstId);
    const held = card ? this.cardHold(slug, card) : null;
    if (held) return held;
    const eat = this.economy.eatState(slug);
    // A card a bite deferred starts whether or not its project eats (startQueued, FIX-69): a paused eat never holds it.
    if (eat.state === "paused" && !this.biteQueue.has(slug, firstId))
      return eat.reason === "usage"
        ? "the eat is paused for usage: it resumes when the usage window has room again"
        : "the eat is paused (bask): bite a card or eat again to start them";
    const maxAgents = this.d.settings.get().scheduler.maxAgents;
    const active = this.activeCount();
    if (active >= maxAgents) return `every agent slot is taken (${active} of ${maxAgents})`;
    return null;
  }

  /** Each card's newest attempt and how many it had, in one read (UI-47). */
  latestAttempts(
    this: Heart,
    project: string,
  ): Map<string, { n: number; startedAt: string; open: boolean; reason: string | null }> {
    const rows = this.d.db.all<{
      card_id: string;
      n: number;
      started_at: string;
      ended_at: string | null;
      reason: string | null;
    }>(
      `SELECT a.card_id, c.n, a.started_at, a.ended_at, a.reason FROM card_attempts a
       JOIN (SELECT card_id, MAX(id) AS last, COUNT(*) AS n FROM card_attempts WHERE project = ? GROUP BY card_id) c
         ON c.last = a.id
       WHERE a.project = ?`,
      project,
      project,
    );
    return new Map(
      rows.map((r) => [
        r.card_id,
        { n: r.n, startedAt: r.started_at, open: r.ended_at === null, reason: r.reason },
      ]),
    );
  }

  /** When each card's sessions last said something, in one read (UI-54). */
  lastMessageTimes(this: Heart, project: string): Map<string, string> {
    const rows = this.d.db.all<{ card_id: string; at: string }>(
      `SELECT s.card_id, MAX(m.at) AS at FROM sessions s JOIN messages m ON m.session_id = s.id
       WHERE s.project = ? AND s.card_id IS NOT NULL GROUP BY s.card_id`,
      project,
    );
    return new Map(rows.map((r) => [r.card_id, r.at]));
  }

  /** The last attempt's error, or why a blocked card is blocked; null when there is nothing to say. */
  attemptNote(this: Heart, project: string, card: Card, attempt: { reason: string | null }): string | null {
    if (card.status === "blocked") {
      const record = this.recovery.get(project, card.id);
      const why = record ? blockedWhy(record) : attempt.reason;
      return why ? maskSecrets(why) : null;
    }
    return attempt.reason ? maskSecrets(attempt.reason) : null;
  }

  /** The cards of the project that have at least one fang or chew session. */
  cardsThatRan(this: Heart, project: string): Set<string> {
    const rows = this.d.db.all<{ card_id: string }>(
      `SELECT DISTINCT card_id FROM sessions
       WHERE project = ? AND card_id IS NOT NULL AND kind IN ('fang', 'chew')`,
      project,
    );
    return new Set(rows.map((r) => r.card_id));
  }

  /**
   * A card's attempts, newest first (HEART-146), or null when the project has no such card. A blocked card's latest
   * attempt always says why: a stop outside any run (a Ready card boros blocked) is told as an attempt of its own.
   */
  async cardHistory(this: Heart, project: Project, id: string): Promise<CardHistory | null> {
    if (!this.cachedCard(project.slug, id)) await this.boardCards(project);
    const card = this.cachedCard(project.slug, id);
    if (!card) return null;
    const history = cardHistory(this.d.db, project.slug, card.id);
    const attempts =
      card.status === "blocked"
        ? this.withBlockReason(project.slug, card.id, history.attempts)
        : history.attempts;
    return {
      ...history,
      attempts: attempts.map((a) => ({ ...a, reason: a.reason === null ? null : maskSecrets(a.reason) })),
    };
  }

  /** The attempts of a blocked card, the newest one stating why it is blocked now. */
  withBlockReason(this: Heart, project: string, card: string, attempts: HistoryAttempt[]): HistoryAttempt[] {
    const lastChange = (field: "from" | "to"): string | null =>
      this.d.db.get<{ at: string }>(
        `SELECT at FROM events
         WHERE project = ? AND card = ? AND kind = 'card.status_changed' AND json_extract(data, ?) = 'blocked'
         ORDER BY seq DESC LIMIT 1`,
        project,
        card,
        `$.${field}`,
      )?.at ?? null;
    const blockedAt = lastChange("to");
    const [latest, ...earlier] = attempts;
    const current =
      latest?.outcome === "blocked" &&
      (blockedAt === null || latest.endedAt === null || latest.endedAt >= blockedAt)
        ? latest
        : null;
    if (current && current.reason !== null) return attempts;

    // A stop recorded before the card last left Blocked is about an earlier block.
    const record = this.recovery.get(project, card);
    const leftAt = lastChange("from");
    const reason =
      record && (leftAt === null || record.stoppedAt >= leftAt)
        ? blockedWhy(record)
        : "boros recorded no reason; the card's issue may say more.";
    if (current) return [{ ...current, reason }, ...earlier];

    const known =
      blockedAt ??
      this.d.db.get<{ at: string }>(
        "SELECT updated_at AS at FROM cards WHERE project = ? AND id = ?",
        project,
        card,
      )?.at ??
      this.now().toISOString();
    // Never before the attempt it follows: they are listed newest first.
    const at = latest && latest.startedAt > known ? latest.startedAt : known;
    return [{ startedAt: at, endedAt: at, outcome: "blocked", reason, sessions: [] }, ...attempts];
  }

  /** When each card of the project last became done or cancelled, from the event log (ADR 0072). */
  doneTimes(this: Heart, project: string): Map<string, string> {
    const rows = this.d.db.all<{ card: string; at: string }>(
      `SELECT card, MAX(at) AS at FROM events
       WHERE project = ? AND card IS NOT NULL AND kind = 'card.status_changed'
         AND json_extract(data, '$.to') IN ('done', 'cancelled')
       GROUP BY card`,
      project,
    );
    return new Map(rows.map((r) => [r.card, r.at]));
  }

  cachedCards(this: Heart, project: string): Card[] {
    return this.d.db
      .all<{ json: string }>("SELECT json FROM cards WHERE project = ? ORDER BY rowid", project)
      .map((r) => cachedJson(r.json));
  }

  /**
   * GitHub is the source of truth: the cache becomes its list, in its order, and a card gone from it leaves. A card
   * cached under an old id and now listed under its issue reference is the same card (ADR 0035): what the heart
   * stored under the old id moves to the new one, and the old id stays recorded as its alias; a dependency on that
   * old id becomes one on the card's id (HEART-141).
   */
  replaceCards(this: Heart, project: Project, listed: Card[]): void {
    const cards = this.canonicalDependencies(project.slug, listed);
    const gone = new Map(this.cachedCards(project.slug).map((c) => [c.id, c]));
    // The card a listed one was cached as: under its own id, or under its old id before it was read by its issue.
    const cachedAs = (c: Card): string => (!gone.has(c.id) && c.alias && gone.has(c.alias) ? c.alias : c.id);
    const renamed = new Map(cards.map((c) => [c.id, cachedAs(c)]));
    const changed = cards.filter((c) => {
      const was = renamed.get(c.id) ?? c.id;
      const before = gone.get(was);
      gone.delete(was);
      // Compared as stored: JSON drops the fields a listing leaves undefined.
      return !isDeepStrictEqual(before, JSON.parse(JSON.stringify(normalizeCardPriority(c))));
    });
    this.keepCardVersions();
    // Read before the rows are replaced: cacheCard needs to know which card left the backlog.
    const before = new Map(this.cachedCards(project.slug).map((c) => [c.id, c.status]));
    this.d.db.tx(() => {
      // First, so that the leases and the rest of the state each card is cached with are under its listed id.
      this.cardAliases.adopt(project.slug, cards);
      for (const [id, was] of renamed) if (was !== id) this.backend.forget(project, was);
      // As GitHub listed them: the base of the cached backend's merges is what its issues hold.
      for (const c of listed) this.backend.seen(project, c);
      for (const id of gone.keys()) this.backend.forget(project, id);
      this.d.db.run("DELETE FROM cards WHERE project = ?", project.slug);
      for (const c of cards) this.cacheCard(project.slug, c, before.get(renamed.get(c.id) ?? c.id) ?? null);
      this.d.db.kvSet(listedKey(project.slug), this.now().toISOString());
    });
    this.boardListed(project.slug);
    // A running card's own run works from the edited card too.
    for (const c of changed) this.runner.amend(project.slug, c);
    // Open boards hear what changed on GitHub; a card gone from it reads as cancelled.
    const removed = [...gone.values()].map((c) => ({ ...c, status: "cancelled" as const }));
    for (const c of [...changed, ...removed])
      this.hub.publish(
        { type: "card.updated", project: project.slug, cardId: c.id, status: c.status },
        project.slug,
      );
  }

  /**
   * The project's board was brought level with GitHub: recorded in the event log, which the board SLO is measured
   * from (boros#1374). A system event, so it never fails the listing it reports.
   */
  boardListed(this: Heart, project: string): void {
    this.systemEvents.record({
      kind: "board.listed",
      project: "",
      card: null,
      actor: "heart",
      data: { project },
    });
  }

  /** The versions boros's copies of each card were made from, kept across restarts (FIX-177). */
  keepCardVersions(this: Heart): void {
    const key = (project: string, id: string) => `card-versions:${project}/${id}`;
    const store: CardVersions = {
      get: (project, id) => JSON.parse(this.d.db.kvGet(key(project, id)) ?? "[]") as Card[],
      set: (project, id, versions) => this.d.db.kvSet(key(project, id), JSON.stringify(versions)),
      delete: (project, id) => void this.d.db.run("DELETE FROM kv WHERE key = ?", key(project, id)),
      held: (project, id) =>
        this.d.db.get("SELECT 1 FROM leases WHERE project = ? AND card_id = ?", project, id) !== undefined,
    };
    this.backend.keepVersions(store);
  }

  /** Card storage migrations not finished: `boros status` and the UI show them. */
  cardMigrations(this: Heart): CardMigration[] {
    const known = new Set(this.projects.list().map((p) => p.slug));
    return this.migrationStore.unfinished().filter((m) => known.has(m.project));
  }

  /** Unfinished migrations that are due run again, without the tick waiting for them. */
  resumeMigrations(this: Heart, projects: Project[]): void {
    const now = this.now().getTime();
    for (const m of this.cardMigrations()) {
      const project = projects.find((p) => p.slug === m.project);
      if (!project || (m.retryAt && Date.parse(m.retryAt) > now)) continue;
      void this.d.backend
        .resumeMigration?.(project)
        .catch((e) => this.problem(e, `card migration of ${project.slug}`));
    }
  }

  migrationLines(this: Heart, project: string): string[] {
    const migration = this.cardMigrations().find((m) => m.project === project);
    if (!migration) return [];
    const { done, total, failures, retryAt } = migration;
    const minutes = retryAt ? Math.ceil((Date.parse(retryAt) - this.now().getTime()) / 60_000) : 0;
    return [
      `- moving cards to GitHub fields: ${done}/${total} moved, ${failures.length} failed${minutes > 0 ? `, retrying in ${minutes} min` : ""}`,
      ...failures.slice(0, 5).map((f) => `  - ${f.card}: ${f.error}`),
      ...(failures.length > 5 ? [`  - and ${failures.length - 5} more`] : []),
    ];
  }

  /**
   * An event the loop acts on at once (a card moved or merged, an answer, a CI result): a tick now, while the loop
   * runs (start). Before that, only the heart's own commands tick.
   */
  wake(this: Heart): void {
    if (this.timer) this.tickSoon();
  }

  /**
   * One tick now, or one more right after the running one: the loop's timer and every event tick through here, so
   * they never overlap one another. A command (eat, resume) still awaits its own tick at once.
   */
  tickSoon(this: Heart): void {
    if (this.ticking) {
      this.tickAgain = true;
      return;
    }
    this.ticking = true;
    void this.tick()
      .catch((e) => this.problem(e))
      .finally(() => {
        this.ticking = false;
        if (!this.tickAgain) return;
        this.tickAgain = false;
        this.tickSoon();
      });
  }

  /** The statuses of a project's cards as last cached: for views polled too often to ask GitHub. */
  cardStatuses(this: Heart, project: string): CardStatus[] {
    return this.d.db
      .all<{ status: CardStatus }>("SELECT status FROM cards WHERE project = ?", project)
      .map((r) => r.status);
  }

  /** Every enabled AI with the models it offers (UI-51), grouped by AI; a runtime not installed here is left out. */
  modelCatalogue(this: Heart): ModelCatalogueResponse {
    const settings = this.d.settings.get();
    const ais: ModelCatalogueResponse["ais"] = [];
    for (const runtime of RUNTIMES) {
      if (!settings.runtimes[runtime]?.enabled) continue;
      const catalogue = this.d.adapters[runtime]?.catalogue?.();
      if (!catalogue) continue;
      ais.push({
        runtime,
        models: catalogue.models,
        efforts: catalogue.supportsEffort ? [...Effort.options] : [],
      });
    }
    return { ais };
  }

  /** The entry a card runs on: its pinned model, or `default` when the routing matrix decides. */
  async cardModel(this: Heart, projectSlug: string, cardId: string): Promise<CardModelResponse> {
    const project = this.projects.get(projectSlug);
    const card = (await this.cards(project)).find((c) => c.id === cardId);
    if (!card) throw new Error(`${project.slug} has no card ${cardId}`);
    return { inUse: card.modelOverride ?? "default" };
  }

  /** Pin a model on a card, or remove its pin with `null`; the change is saved with the card. */
  async setModelOverride(
    this: Heart,
    projectSlug: string,
    cardId: string,
    override: ModelOverride | null,
    /** `held`: the caller already holds the card's edit (a grooming action's guard) and frees it itself. */
    opts: { held?: boolean } = {},
  ): Promise<CardModelResponse> {
    const project = this.projects.get(projectSlug);
    const key = `${project.slug}/${cardId}`;
    if (!opts.held) {
      if (this.editing.has(key)) throw new Error(`another edit of ${cardId} is being saved: try again`);
      this.editing.add(key);
    }
    try {
      const card = (await this.cards(project)).find((c) => c.id === cardId);
      if (!card) throw new Error(`${project.slug} has no card ${cardId}`);
      if (card.status !== "backlog" && card.status !== "ready")
        throw new Error(`${cardId} is ${card.status}: only backlog and Ready cards can change model`);
      if (this.running.has(key)) throw new Error(`${cardId} is running: its model can no longer change`);
      if (override) {
        const entry = this.modelCatalogue().ais.find((a) => a.runtime === override.runtime);
        if (!entry) throw new Error(`${override.runtime} is not enabled or not installed here`);
        if (!entry.models.some((m) => m.id === override.model))
          throw new Error(`${override.runtime} offers no model ${override.model}`);
        if (override.effort && entry.efforts.length === 0)
          throw new Error(`${override.runtime} takes no effort level`);
      }
      const { modelOverride: _old, ...rest } = card;
      const updated: Card = override ? { ...rest, modelOverride: override } : rest;
      await this.backend.updateCard(project, updated);
      this.cacheCard(project.slug, updated);
      await this.backend
        .comment(
          project,
          updated,
          override
            ? `model pinned by the user: ${override.model} on ${override.runtime}`
            : "model pin removed by the user",
        )
        .catch((e) => this.problem(e, `commenting on ${cardId}'s model`));
      this.hub.publish(
        { type: "card.updated", project: project.slug, cardId, status: updated.status },
        project.slug,
      );
      return { inUse: override ?? "default" };
    } finally {
      if (!opts.held) this.editing.delete(key);
    }
  }

  /** A card and its live state, or null when there is no such project or card. */
  async cardDetails(this: Heart, projectSlug: string, cardId: string): Promise<CardDetails | null> {
    const project = this.projects.list().find((p) => p.slug === projectSlug);
    if (!project) return null;
    // Live updates ask often: only a card the cache does not know yet is looked up on GitHub.
    const cached = await this.status.details(project.slug, cardId);
    if (cached) return cached;
    await this.cards(project);
    return this.status.details(project.slug, cardId);
  }

  /**
   * The local copy of a card (status files and the head's facts read it without calling GitHub). The card's lease, if
   * it holds one, changes with it in the same transaction (FIX-136): whatever changed its write scope (a widening, a
   * head's edit, a refresh, an edit on its issue), the scheduler plans from the paths the card has now.
   */
  cacheCard(
    this: Heart,
    project: string,
    c: Card,
    was: CardStatus | null = this.cachedCard(project, c.id)?.status ?? null,
    /** Writes that must commit or roll back with the card's row. */
    withIt?: () => void,
  ): void {
    // A savepoint, not Db.tx: it also nests inside the transaction of replaceCards.
    this.d.db.raw.exec("SAVEPOINT cache_card");
    try {
      this.writeCachedCard(project, c);
      this.syncLease(project, c);
      withIt?.();
      // A status the card changed to without boros's own move (on GitHub, by a reconcile) ends one interval and starts
      // the next at once (HEART-165); a change already logged by the caller records nothing.
      recordStatusChange(this.events, project, c.id, was, c.status);
      this.d.db.raw.exec("RELEASE cache_card");
    } catch (e) {
      this.d.db.raw.exec("ROLLBACK TO cache_card; RELEASE cache_card");
      throw e;
    }
    // An interview ends when its card leaves the backlog (promoted or cancelled), in lick all or on its own (FIX-51).
    if (was === "backlog" && c.status !== "backlog") this.endInterview(project, c.id);
    // A queued card that left the backlog leaves lick all.
    this.interviews.cardChanged(project, c);
    // A card chat leaves the sidebar with its card; it stays readable in History.
    if (c.status === "done" || c.status === "cancelled") {
      // A done or cancelled card is never retried automatically (ADR 0040).
      this.recovery.drop(project, c.id);
      const chat = this.sessions.chats.forCard(project, c.id);
      if (chat) this.archiveChat(chat.sessionId);
    }
  }

  writeCachedCard(this: Heart, project: string, c: Card): void {
    this.d.db.run(
      "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project, id) DO UPDATE SET status = excluded.status, risk = excluded.risk, json = excluded.json, updated_at = excluded.updated_at",
      project,
      c.id,
      c.status,
      c.risk,
      JSON.stringify(normalizeCardPriority(c)),
      this.now().toISOString(),
    );
  }

  /** The lease the card holds, if any, covers exactly its write scope; when it started is kept. */
  syncLease(this: Heart, project: string, c: Card): void {
    this.d.db.run(
      "UPDATE leases SET scopes = ? WHERE project = ? AND card_id = ?",
      JSON.stringify(c.writeScope.map((w) => parseScope(w, c.repo))),
      project,
      c.id,
    );
  }

  /**
   * Bring every lease up to date with its card as cached, without asking GitHub: a lease left with paths its card no
   * longer has (by a heart before FIX-136) stops holding them without a restart of the card.
   */
  repairLeases(this: Heart): void {
    // Called first thing at a restart: a write before the first listing merges over the versions kept before it.
    this.keepCardVersions();
    const leases = this.d.db.all<{ project: string; card_id: string }>("SELECT project, card_id FROM leases");
    for (const l of leases) {
      const card = this.cachedCard(l.project, l.card_id);
      if (card) this.syncLease(l.project, card);
    }
    // The same first step of a restart picks up the eval cases it cut short (HEART-62).
    this.resumeProblemCases();
  }

  /**
   * Move a card to `status`: on the backend, then in the cache together with the one `card.status_changed` event of
   * the change, in one transaction (ADR 0072). Every status change boros makes goes through here; a card already in
   * `status` records nothing. `merged: false`: the card is done without a merge of its own, so the digest does not
   * list it as merged.
   */
  async setCardStatus(
    this: Heart,
    project: Project,
    card: Card,
    status: CardStatus,
    { merged = true }: { merged?: boolean } = {},
  ): Promise<void> {
    const was = this.cachedCard(project.slug, card.id)?.status ?? null;
    const seen = this.events.lastStatusChange(project.slug, card.id)?.seq ?? 0;
    await this.backend.setStatus(project, card, status);
    // Read after the write: another call or a reconcile may have moved the card while it was on its way.
    const cached = this.cachedCard(project.slug, card.id);
    const last = this.events.lastStatusChange(project.slug, card.id);
    const recorded = last !== null && last.seq > seen && last.to === status;
    const from = cached && cached.status !== status ? cached.status : was;
    this.cacheCard(project.slug, { ...(cached ?? card), status }, cached?.status ?? null, () => {
      if (recorded || from === status) return;
      this.events.append({
        kind: "card.status_changed",
        project: project.slug,
        card: card.id,
        actor: "heart",
        data: { from, to: status },
      });
    });
    // A cancelled card leaves no pull request open, whoever cancelled it; its branch keeps the work.
    if (status === "cancelled") {
      // A lessons card waiting for approval is no running card: release its wait, so it sees it was cancelled.
      if (LESSONS.test(card.id)) this.runner.approve(project.slug, card.id);
      // A running card's own run keeps its work and removes its worktree when it stops.
      if (!this.running.has(`${project.slug}/${card.id}`)) await this.dropWorktree(project, card);
      const closed = await this.backend
        .closePullRequests(project, card, `Closed: card ${card.id} was cancelled. Its branch is kept.`)
        .catch((e) => {
          this.problem(e, `closing ${card.id}'s pull request`);
          return [] as number[];
        });
      if (closed.length > 0)
        await this.backend
          .comment(project, card, `Closed its pull request(s): ${closed.map((n) => `#${n}`).join(", ")}.`)
          .catch(() => {});
    }
    if (status === "done" && merged) {
      this.digest.recordMerged(project.slug, card);
      this.queueProblemCase(project, { ...(this.cachedCard(project.slug, card.id) ?? card), status });
    }
    this.hub.publish({ type: "card.updated", project: project.slug, cardId: card.id, status }, project.slug);
  }

  /**
   * A cancelled card nobody runs no longer needs its worktree: its unfinished work is kept (on its branch, or on its
   * kept ref in the middle of a rebase or merge: see Git.keepWork), and the worktree goes.
   */
  async dropWorktree(this: Heart, project: Project, card: Card): Promise<void> {
    // A card whose id changed (AREA-N to repo#N, ADR 0035) may hold kept work under its old id: look up every id.
    const ids = new Set<string>([card.id]);
    if (card.alias) ids.add(card.alias);
    const moved = this.cardAliases.idOf(project.slug, card.id);
    if (moved) ids.add(moved);
    for (const row of this.d.db.all<{ alias: string }>(
      "SELECT alias FROM card_aliases WHERE project = ? AND id = ?",
      project.slug,
      card.id,
    ))
      ids.add(row.alias);
    const found = [...ids].find((id) =>
      existsSync(join(this.d.paths.worktrees, project.slug, worktreeFolder(id))),
    );
    const repo = project.repos.find((r) => r.name === card.repo);
    if (!repo || found === undefined) return;
    const worktree = join(this.d.paths.worktrees, project.slug, worktreeFolder(found));
    try {
      // The branch the card's run recorded; without one (a rescue), the worktree's own branch names the work.
      const branch =
        this.d.db.kvGet(`branch:${project.slug}/${card.id}`) ||
        this.d.db.kvGet(`branch:${project.slug}/${found}`) ||
        undefined;
      await new Git(worktree).keepWork(`wip(${card.id}): kept when cancelled`, branch);
      await new Git(repo.path).removeWorktree(worktree);
    } catch (e) {
      // Never remove a worktree whose work could not be kept.
      this.problem(e, `keeping ${card.id}'s work before removing its worktree`);
    }
  }
}

/** A cached card, its priority normalised: rows cached before priority levels only hold priorityCritical. */
function cachedJson(json: string): Card {
  return normalizeCardPriority(JSON.parse(json) as Card);
}
