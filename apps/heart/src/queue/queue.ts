import type { ApprovalTrain, QueueEntryView, QueueRemoval } from "@boros/shared";
import { findCulprit } from "./bisect";
import type { Combined } from "./combined";
import { planQueue } from "./order";
import type { QueueStore } from "./store";

/** What a card's turn in the queue ended with. */
export type Turn<R> =
  /** Its merge step ran (`tested`: inside a batch whose combined CI passed), and returned this. */
  | { kind: "ran"; result: R }
  /** It turned its batch's combined CI red: these checks failed. */
  | { kind: "red"; checks: string[] }
  /** It left the queue before its turn. */
  | { kind: "dropped"; reason: string };

/** A card's merge step: with `tested`, CI already passed on it together with the cards ahead. */
export type MergeStep<R> = (tested: boolean) => Promise<R>;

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

/** How long a repository whose combined branch showed no CI merges one card at a time before trying again. */
export const NO_COMBINED_MS = 60 * 60_000;

/**
 * The merge queue (FIX-57): every card merges through it. Each card is tested on top of the default branch and the
 * cards ahead of it; cards with disjoint files are tested together, and a red batch drops its culprit by itself.
 * Entries live in the database, so a restart keeps every card's place; the waiting merge steps live in this process
 * and come back as the cards' runs reach their merge again.
 */
export class MergeQueue {
  private readonly waiting = new Map<string, Waiter>();
  private pumping: Promise<void> | null = null;
  /** Repositories whose combined branch showed no CI (project/repo -> until when): their cards go one at a time. */
  private readonly noCombined = new Map<string, number>();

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
    const runnable = queued.filter(
      (e) =>
        ready(e.project, e.card) &&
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
      if (x.critical !== y.critical) return x.critical ? -1 : 1;
      return x.seq - y.seq;
    })[0];
    return best ?? null;
  }

  private async process(batch: QueueEntryView[]): Promise<void> {
    const first = batch[0];
    if (!first) return;
    const repo = `${first.project}/${first.repo}`;
    if (batch.length === 1 || (this.noCombined.get(repo) ?? 0) > this.d.now().getTime()) {
      await this.run(first, false);
      return;
    }
    const names = batch.map((e) => e.card).join(", ");
    for (const e of batch)
      this.d.store.update(e.project, e.card, { state: "testing", note: `tested together: ${names}` });
    this.d.changed?.();
    const combined = await this.d.testCombined(first.project, batch);
    if (combined.state === "success") {
      for (const e of batch) await this.run(e, true);
      return;
    }
    this.settle(batch);
    if (combined.state === "none") {
      // No CI on the combined branch: one card at a time, each on its own pull request's CI, for a while.
      this.noCombined.set(repo, this.d.now().getTime() + NO_COMBINED_MS);
      await this.run(first, false);
      return;
    }
    if (combined.state === "conflict") {
      // Its branch does not merge with the cards ahead: it is tested alone, on its own turn.
      this.d.store.update(first.project, combined.card, {
        solo: true,
        note: "tested alone: conflicts in a batch",
      });
      return;
    }
    let checks = combined.checks;
    const found = await findCulprit(batch, async (cards) => {
      for (const c of cards)
        this.d.store.update(c.project, c.card, {
          state: "testing",
          note: `finding the culprit of red ${checks.join(", ") || "CI"}`,
        });
      this.d.changed?.();
      const r = await this.d.testCombined(first.project, cards);
      if (r.state === "failure" && r.checks.length > 0) checks = r.checks;
      return r.state === "success";
    });
    this.settle(batch);
    if (!found) return;
    const { culprit, green } = found;
    const why = `CI failed with it in the merge queue (${checks.join(", ") || "a check failed"}), tested on top of the default branch${green.length > 0 ? ` and ${green.map((g) => g.card).join(", ")}` : ""}.`;
    this.d.store.remove(culprit.project, culprit.card, "culprit", why, this.d.now());
    const waiter = this.waiting.get(key(culprit.project, culprit.card));
    this.waiting.delete(key(culprit.project, culprit.card));
    waiter?.resolve({ kind: "red", checks });
    this.d.changed?.();
    // The cards found green ahead of it merge now; those after it were not tested without it and wait their turn.
    for (const e of green) await this.run(e, true);
  }

  /** Cards back to queued after a test, keeping their place. */
  private settle(batch: QueueEntryView[]): void {
    for (const e of batch) this.d.store.update(e.project, e.card, { state: "queued", note: undefined });
    this.d.changed?.();
  }

  private async run(entry: QueueEntryView, tested: boolean): Promise<void> {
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
