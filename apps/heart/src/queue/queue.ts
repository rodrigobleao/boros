import type { ApprovalTrain, QueueEntryView, QueueRemoval } from "@boros/shared";
import { findCulprit } from "./bisect";
import type { Combined } from "./combined";
import { byPriority, planQueue } from "./order";
import type { QueueStore } from "./store";

/** What a card's turn in the queue ended with. */
export type Turn<R> =
  /** Its merge step ran (`tested`: inside a batch whose combined CI passed), and returned this. */
  | { kind: "ran"; result: R }
  /** It turned its batch's combined CI red: these checks failed. */
  | { kind: "red"; checks: string[] }
  /** It left the queue before its turn. */
  | { kind: "dropped"; reason: string };

/**
 * What CI passed on for a card in its batch: the tree of its commit on the queue's branch (null when unknown). The
 * merge step may skip its own CI only when its branch, brought up to date, has exactly that tree (#558).
 */
export interface Tested {
  tree: string | null;
}

/** A card's merge step: with `tested`, CI already passed on it together with the cards ahead. */
export type MergeStep<R> = (tested: Tested | null) => Promise<R>;

export interface QueueDeps {
  store: QueueStore;
  /** The heart's merge lock: one batch at a time, never at the same time as another merge. */
  lock: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Run CI on these cards together on top of the default branch. */
  testCombined: (project: string, cards: QueueEntryView[]) => Promise<Combined>;
  now: () => Date;
  /** The queue changed: the apps refresh the Approvals page. */
  changed?: () => void;
  /** A problem of the queue itself. */
  problem?: (e: unknown, where: string) => void;
  /**
   * Main's open red incident for a repository (FIX-110's state, read again each time), or null while main is green.
   * While it is open the repository's queue pauses, except for the incident's own fix card; FIX-110 searches main's
   * culprit, so the queue never runs a second search against main.
   */
  mainIncident?: (project: string, repo: string) => { fixCard: string | null } | null;
  /**
   * Whether FIX-97's CI incident of the project pauses this card's merge (CI does not run there now): the queue waits
   * on that one incident instead of opening its own.
   */
  ciPaused?: (project: string, card: string) => boolean;
}

/** What joins the queue: everything but its place, which the queue gives. */
export type Joining = Omit<QueueEntryView, "seq" | "joinedAt" | "state">;

/** Why a merge step's result is not a merge; null when the card merged. */
export type Unmerged<R> = (result: R) => string | null;

interface Waiter {
  step: MergeStep<unknown>;
  unmerged: Unmerged<unknown>;
  resolve: (turn: Turn<unknown>) => void;
  reject: (e: unknown) => void;
}

const key = (project: string, card: string) => `${project}/${card}`;

/** How long a repository whose combined CI keeps not running merges one card at a time before trying again. */
export const NO_COMBINED_MS = 60 * 60_000;

/** The first wait after a combined CI that did not run; it doubles on each one in a row, up to INFRA_RETRY_MAX_MS. */
export const INFRA_RETRY_MS = 60_000;
export const INFRA_RETRY_MAX_MS = 30 * 60_000;
/**
 * Combined CIs in a row that did not run before the repository's cards go one at a time, each on its own pull
 * request's CI (a repository whose CI never runs on the queue's branch would otherwise never merge).
 */
export const INFRA_FALLBACK_AFTER = 3;

/** Stops a culprit search whose ground changed: main turned red, or a run did not give a result. */
class SearchStopped extends Error {
  constructor(readonly why: string) {
    super(why);
  }
}

/**
 * The merge queue (FIX-57): every card merges through it. Each card is tested on top of the default branch and the
 * cards ahead of it; cards with disjoint files are tested together, and a red batch drops its culprit by itself.
 * Entries live in the database, so a restart keeps every card's place; the waiting merge steps live in this process
 * and come back as the cards' runs reach their merge again.
 */
export class MergeQueue {
  private readonly waiting = new Map<string, Waiter>();
  private pumping: Promise<void> | null = null;
  /** Repositories whose combined CI kept not running (project/repo -> until when): their cards go one at a time. */
  private readonly noCombined = new Map<string, number>();
  /** Repositories whose last combined CI did not run: when to try again, and how many in a row. */
  private readonly infra = new Map<string, { until: number; streak: number }>();

  constructor(private readonly d: QueueDeps) {
    // A test or a merge cut short by a restart: the card is queued again in its place, and its run takes its turn.
    for (const e of d.store.entries())
      if (e.state === "testing" || e.state === "merging")
        d.store.update(e.project, e.card, { state: "queued", note: undefined });
  }

  /** Join the queue, or keep the place already held (a card that joins again after a restart or a fix). */
  join(entry: Joining, state: QueueEntryView["state"] = "queued"): QueueEntryView {
    const held = this.d.store.get(entry.project, entry.card);
    const next: QueueEntryView = {
      ...entry,
      seq: held?.seq ?? this.d.store.nextSeq(),
      joinedAt: held?.joinedAt ?? this.d.now().toISOString(),
      state,
    };
    this.d.store.put(next);
    this.d.changed?.();
    return next;
  }

  /** A high-risk card waits for the user's approval before it joins the queue. */
  awaitApproval(entry: Joining): QueueEntryView {
    return this.join(entry, "approval");
  }

  /** The user approved a card: it is queued, in its place. */
  approved(project: string, card: string): void {
    const entry = this.d.store.get(project, card);
    if (entry?.state === "approval") this.d.store.update(project, card, { state: "queued" });
    this.d.changed?.();
  }

  /** Whether the card waits for the user's approval in the queue's records. */
  isWaiting(project: string, card: string): boolean {
    return this.d.store.get(project, card)?.state === "approval";
  }

  isQueued(project: string, card: string): boolean {
    const state = this.d.store.get(project, card)?.state;
    return state !== undefined && state !== "approval";
  }

  /**
   * A card's turn: it waits for its place in the queue, then its merge step runs (or it is blamed for a red batch).
   * `unmerged` tells from the step's result why the card did not merge (null: it merged).
   */
  turn<R>(entry: Joining, step: MergeStep<R>, unmerged: Unmerged<R>): Promise<Turn<R>> {
    const k = key(entry.project, entry.card);
    this.join(entry);
    const turn = new Promise<Turn<R>>((resolve, reject) => {
      this.waiting.get(k)?.resolve({ kind: "dropped", reason: "it joined the queue again" });
      this.waiting.set(k, {
        step: step as MergeStep<unknown>,
        unmerged: (r) => unmerged(r as R),
        resolve: resolve as (t: Turn<unknown>) => void,
        reject,
      });
    });
    this.kick();
    return turn;
  }

  /** Remove a card from the queue (its run ended without merging, or the user dropped it), with why. */
  leave(project: string, card: string, reason: string, outcome: QueueRemoval["outcome"] = "left"): void {
    const removed = this.d.store.remove(project, card, outcome, reason, this.d.now());
    const waiter = this.waiting.get(key(project, card));
    this.waiting.delete(key(project, card));
    waiter?.resolve({ kind: "dropped", reason });
    if (removed || waiter) this.d.changed?.();
  }

  /**
   * Remove entries whose card's run no longer goes on: no merge step waits for it and `stale` gives why (the card was
   * cancelled, ended elsewhere, or will not run again). Without this a dependent would start from its branch and wait
   * for it in the queue forever. A card whose merge step waits now is never pruned.
   */
  prune(stale: (entry: QueueEntryView) => string | null): string[] {
    const pruned: string[] = [];
    for (const e of this.d.store.entries()) {
      if (this.waiting.has(key(e.project, e.card))) continue;
      const why = stale(e);
      if (why === null) continue;
      this.leave(e.project, e.card, why);
      pruned.push(key(e.project, e.card));
    }
    if (pruned.length > 0) this.kick();
    return pruned;
  }

  /** The Approvals page: cards waiting for the user, every queued card in merge order, and recent removals. */
  view(project?: string): ApprovalTrain {
    const all = this.d.store.entries().filter((e) => project === undefined || e.project === project);
    const queued = all.filter((e) => e.state !== "approval");
    const projects = [...new Set(queued.map((e) => e.project))];
    return {
      waiting: all.filter((e) => e.state === "approval").sort((a, b) => a.seq - b.seq),
      queue: projects.flatMap((p) => planQueue(queued.filter((e) => e.project === p)).flat()),
      removed: this.d.store.removals().filter((r) => project === undefined || r.project === project),
    };
  }

  /** Look again for a batch: main turned green, or a wait after CI that did not run is over (each tick). */
  poke(): void {
    this.kick();
  }

  /** Wait until no batch is being processed (tests). */
  async idle(): Promise<void> {
    while (this.pumping) await this.pumping;
  }

  private kick(): void {
    if (this.pumping) return;
    this.pumping = this.pump()
      .catch((e: unknown) => this.d.problem?.(e, "merge queue"))
      .finally(() => {
        this.pumping = null;
        if (this.nextBatch()) this.kick();
      });
  }

  private async pump(): Promise<void> {
    for (;;) {
      // Planned inside the lock: what changed while another merge held it counts.
      const more = await this.d.lock(async () => {
        const batch = this.nextBatch();
        if (!batch) return false;
        await this.process(batch);
        return true;
      });
      if (!more) return;
    }
  }

  /**
   * The next batch to test: the queue's order over the cards whose merge step waits now. A card whose queued
   * dependency has not reached its merge yet waits for it.
   */
  private nextBatch(): QueueEntryView[] | null {
    const queued = this.d.store.entries().filter((e) => e.state !== "approval");
    const inQueue = new Set(queued.map((e) => key(e.project, e.card)));
    const ready = (project: string, card: string) => this.waiting.has(key(project, card));
    const now = this.d.now().getTime();
    const runnable = queued.filter(
      (e) =>
        ready(e.project, e.card) &&
        !this.paused(e, now) &&
        e.dependsOn.every((dep) => !inQueue.has(key(e.project, dep)) || ready(e.project, dep)),
    );
    const firsts = [...new Set(runnable.map((e) => e.project))]
      .map((p) => planQueue(runnable.filter((e) => e.project === p))[0])
      .filter((b): b is QueueEntryView[] => b !== undefined && b.length > 0);
    // Across projects, the batch whose first card goes first.
    const best = firsts.sort((a, b) => {
      const x = a[0];
      const y = b[0];
      if (!x || !y) return 0;
      return byPriority(x, y);
    })[0];
    return best ?? null;
  }

  /**
   * Whether a card waits now: its repository's main is red (all but the incident's fix card), or its last combined
   * CI did not run and the retry is not due.
   */
  private paused(e: QueueEntryView, now: number): boolean {
    const incident = this.d.mainIncident?.(e.project, e.repo);
    if (incident) return incident.fixCard !== e.card;
    if (this.d.ciPaused?.(e.project, e.card)) return true;
    return (this.infra.get(`${e.project}/${e.repo}`)?.until ?? 0) > now;
  }

  private mainRed(e: QueueEntryView): boolean {
    return (this.d.mainIncident?.(e.project, e.repo) ?? null) !== null;
  }

  private async process(batch: QueueEntryView[]): Promise<void> {
    const first = batch[0];
    if (!first) return;
    const repo = `${first.project}/${first.repo}`;
    if (batch.length === 1 || (this.noCombined.get(repo) ?? 0) > this.d.now().getTime()) {
      await this.run(first, null);
      return;
    }
    const names = batch.map((e) => e.card).join(", ");
    for (const e of batch)
      this.d.store.update(e.project, e.card, { state: "testing", note: `tested together: ${names}` });
    this.d.changed?.();
    const combined = await this.d.testCombined(first.project, batch);
    if (combined.state === "success") {
      this.infra.delete(repo);
      for (const e of batch) await this.run(e, { tree: combined.trees?.[e.card] ?? null });
      return;
    }
    this.settle(batch);
    if (combined.state === "infra") {
      this.waitAfterInfra(repo, batch, combined.why);
      return;
    }
    if (combined.state === "untestable") {
      // CI cannot run on a combined commit here: one card at a time, each on its own pull request's CI.
      this.noCombined.set(repo, this.d.now().getTime() + NO_COMBINED_MS);
      await this.run(first, null);
      return;
    }
    this.infra.delete(repo);
    if (combined.state === "conflict") {
      // Its branch does not merge with the cards ahead: it is tested alone, on its own turn.
      this.d.store.update(first.project, combined.card, {
        solo: true,
        note: "tested alone: conflicts in a batch",
      });
      return;
    }
    if (this.mainRed(first)) {
      // Main is red: FIX-110 owns the search for main's culprit. The batch waits, in its place, for main.
      this.note(batch, "waiting for the default branch to be green");
      return;
    }
    let checks = combined.checks;
    const trees = new Map<string, string>();
    const search = findCulprit(batch, async (cards) => {
      if (this.mainRed(first)) throw new SearchStopped("the default branch turned red");
      for (const c of cards)
        this.d.store.update(c.project, c.card, {
          state: "testing",
          note: `finding the culprit of red ${checks.join(", ") || "CI"}`,
        });
      this.d.changed?.();
      const r = await this.d.testCombined(first.project, cards);
      if (r.state === "infra" || r.state === "untestable") throw new SearchStopped(r.why);
      if (r.state === "conflict") throw new SearchStopped(`${r.card} conflicts with the cards ahead`);
      if (r.state === "failure" && r.checks.length > 0) checks = r.checks;
      if (r.state === "success")
        for (const [card, tree] of Object.entries(r.trees ?? {})) trees.set(card, tree);
      return r.state === "success";
    });
    const found = await search.catch((e: unknown) => {
      if (e instanceof SearchStopped) return e;
      throw e;
    });
    this.settle(batch);
    if (found instanceof SearchStopped) {
      // No card is blamed on a result that did not happen: the batch is tested again later, in its place.
      if (this.mainRed(first)) this.note(batch, "waiting for the default branch to be green");
      else this.waitAfterInfra(repo, batch, found.why);
      return;
    }
    if (!found) return;
    const { culprit, green } = found;
    const why = `CI failed with it in the merge queue (${checks.join(", ") || "a check failed"}), tested on top of the default branch${green.length > 0 ? ` and ${green.map((g) => g.card).join(", ")}` : ""}.`;
    this.d.store.remove(culprit.project, culprit.card, "culprit", why, this.d.now());
    const waiter = this.waiting.get(key(culprit.project, culprit.card));
    this.waiting.delete(key(culprit.project, culprit.card));
    waiter?.resolve({ kind: "red", checks });
    this.d.changed?.();
    // The cards found green ahead of it merge now; those after it were not tested without it and wait their turn.
    for (const e of green) await this.run(e, { tree: trees.get(e.card) ?? null });
  }

  /**
   * CI did not give a result: never red, nobody blamed. The repository waits and tries again, longer each time; after
   * INFRA_FALLBACK_AFTER in a row its cards go one at a time on their own pull request's CI for a while.
   */
  private waitAfterInfra(repo: string, batch: QueueEntryView[], why: string): void {
    const streak = (this.infra.get(repo)?.streak ?? 0) + 1;
    const wait = Math.min(INFRA_RETRY_MS * 2 ** (streak - 1), INFRA_RETRY_MAX_MS);
    const now = this.d.now().getTime();
    if (streak >= INFRA_FALLBACK_AFTER) {
      this.noCombined.set(repo, now + NO_COMBINED_MS);
      this.infra.delete(repo);
      this.note(batch, `${why}: one card at a time on its own CI for now`);
      return;
    }
    this.infra.set(repo, { until: now + wait, streak });
    this.note(batch, `${why}: trying again at ${new Date(now + wait).toISOString()}`);
  }

  private note(batch: QueueEntryView[], note: string): void {
    for (const e of batch) this.d.store.update(e.project, e.card, { note });
    this.d.changed?.();
  }

  /** Cards back to queued after a test, keeping their place. */
  private settle(batch: QueueEntryView[]): void {
    for (const e of batch) this.d.store.update(e.project, e.card, { state: "queued", note: undefined });
    this.d.changed?.();
  }

  private async run(entry: QueueEntryView, tested: Tested | null): Promise<void> {
    const k = key(entry.project, entry.card);
    const waiter = this.waiting.get(k);
    if (!waiter) return;
    this.waiting.delete(k);
    this.d.store.update(entry.project, entry.card, {
      state: "merging",
      note: tested ? "CI passed in its batch: merging" : "testing on top of the default branch",
    });
    this.d.changed?.();
    try {
      const result = await waiter.step(tested);
      const why = waiter.unmerged(result);
      this.d.store.remove(
        entry.project,
        entry.card,
        why === null ? "merged" : "left",
        why ?? "merged",
        this.d.now(),
      );
      waiter.resolve({ kind: "ran", result });
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      this.d.store.remove(entry.project, entry.card, "left", `its merge failed: ${why}`, this.d.now());
      waiter.reject(e);
    } finally {
      this.d.changed?.();
    }
  }
}
