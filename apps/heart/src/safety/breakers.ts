import type { BreakerView, Settings } from "@boros/shared";
import { z } from "zod";
import type { BlockCause } from "../pipeline/recovery";
import type { KvStore } from "./kill-switch";

/** Block causes that count toward a breaker; every other cause (conflict, quota, ci_cancelled, out_of_scope…) never does. */
export const COUNTED_CAUSES: ReadonlySet<BlockCause> = new Set<BlockCause>([
  "ci_failed",
  "review_exhausted",
  "crash",
]);

/** Two red reads of a card's CI closer than this are one run. */
export const SAME_RUN_MS = 60_000;

const Stored = z.object({
  cause: z.string().nullable(),
  openedAt: z.string().nullable(),
  halfOpenAt: z.string().nullable(),
  /** The cool-down of the last opening, which a failed half-open try doubles. */
  coolDownMs: z.number().nullable(),
  trial: z.string().nullable(),
  /** Consecutive red CI runs, cards blocked for an exhausted review and cards blocked for a counted cause. */
  redCi: z.number().int(),
  reviewExhausted: z.number().int(),
  blocked: z.number().int(),
});
type Stored = z.infer<typeof Stored>;

const CLOSED: Stored = {
  cause: null,
  openedAt: null,
  halfOpenAt: null,
  coolDownMs: null,
  trial: null,
  redCi: 0,
  reviewExhausted: 0,
  blocked: 0,
};

/** Something a breaker did, for the digest and the notification. */
export type BreakerEvent =
  | { kind: "opened"; project: string; cause: string; at: string; halfOpenAt: string }
  | { kind: "half_open"; project: string; card: string; at: string }
  | { kind: "closed"; project: string; why: string; at: string };

export interface BreakerDeps {
  kv: KvStore;
  now: () => Date;
  settings: () => Settings["safety"]["breakers"];
  /** Told each opening, half-open start and closing. */
  event: (e: BreakerEvent) => void;
}

/**
 * Each project's circuit breaker (HEART-36): consecutive red CI runs or blocked cards open it; while open no new card
 * starts; after its cool-down exactly one card starts (half-open), whose merge closes it and whose failure opens it
 * again with double the cool-down. Kept in the kv table, so it survives a restart.
 */
export class Breakers {
  /**
   * The last red CI read per card (project/card -> ms): the cache hears only finished states, so a red read again
   * within SAME_RUN_MS is taken for the same run, read twice; a later one is a new run (CI takes minutes).
   */
  private lastRed = new Map<string, number>();
  /** Stops already counted (project/card@stoppedAt). */
  private counted = new Set<string>();

  constructor(private readonly d: BreakerDeps) {}

  private key(project: string): string {
    return `safety.breaker.${project}`;
  }

  private read(project: string): Stored {
    const raw = this.d.kv.get(this.key(project));
    if (!raw) return { ...CLOSED };
    const parsed = Stored.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : { ...CLOSED };
  }

  private save(project: string, s: Stored): void {
    this.d.kv.set(this.key(project), JSON.stringify(s));
  }

  view(project: string): BreakerView {
    const s = this.read(project);
    const state =
      s.openedAt === null
        ? "closed"
        : s.halfOpenAt !== null && this.d.now().getTime() >= Date.parse(s.halfOpenAt)
          ? "half_open"
          : "open";
    return { state, cause: s.cause, openedAt: s.openedAt, halfOpenAt: s.halfOpenAt, trial: s.trial };
  }

  /** Why no new card of the project may start now, or null. */
  hold(project: string): string | null {
    const v = this.view(project);
    if (v.state === "closed") return null;
    if (v.state === "open")
      return `its circuit breaker is open until ${v.halfOpenAt ?? "it is closed"}: ${v.cause ?? ""}`;
    return v.trial ? `its circuit breaker is half-open: ${v.trial} is its one try` : null;
  }

  /** Whether the breaker is not closed: the project's eat waits for it rather than ending. */
  isOpen(project: string): boolean {
    return this.read(project).openedAt !== null;
  }

  /** A card started: in a half-open breaker it is the one try. */
  started(project: string, card: string): void {
    const s = this.read(project);
    if (this.view(project).state !== "half_open" || s.trial) return;
    this.save(project, { ...s, trial: card });
    this.d.event({ kind: "half_open", project, card, at: this.d.now().toISOString() });
  }

  /** CI finished on a card's branch. */
  ci(project: string, card: string, state: string): void {
    const key = `${project}/${card}`;
    const s = this.read(project);
    if (state === "success") {
      this.lastRed.delete(key);
      if (s.redCi !== 0) this.save(project, { ...s, redCi: 0 });
      return;
    }
    if (state !== "failure") return;
    const now = this.d.now().getTime();
    const last = this.lastRed.get(key);
    this.lastRed.set(key, now);
    if (last !== undefined && now - last < SAME_RUN_MS) return;
    const next = { ...s, redCi: s.redCi + 1 };
    this.save(project, next);
    const limit = this.d.settings().redCiRuns;
    if (next.openedAt === null && next.redCi >= limit)
      this.open(project, `${next.redCi} consecutive red CI runs (the last on ${card})`);
  }

  /** A card was blocked for `cause`; `stoppedAt` tells one stop from another. */
  blocked(project: string, card: string, cause: BlockCause, stoppedAt: string): void {
    const key = `${project}/${card}@${stoppedAt}`;
    if (this.counted.has(key)) return;
    this.counted.add(key);
    const s = this.read(project);
    if (s.openedAt !== null) {
      // The half-open try failed: open again for twice as long.
      if (s.trial === card) this.open(project, `${card}, its half-open try, was blocked (${cause})`, true);
      return;
    }
    if (!COUNTED_CAUSES.has(cause)) return;
    const next = {
      ...s,
      blocked: s.blocked + 1,
      reviewExhausted: cause === "review_exhausted" ? s.reviewExhausted + 1 : 0,
    };
    this.save(project, next);
    const limits = this.d.settings();
    if (next.reviewExhausted >= limits.reviewExhaustedCards)
      this.open(
        project,
        `${next.reviewExhausted} consecutive cards blocked by exhausted review rounds (the last ${card})`,
      );
    else if (next.blocked >= limits.blockedCards)
      this.open(
        project,
        `${next.blocked} consecutive cards blocked for ci_failed, review_exhausted or crash (the last ${card}: ${cause})`,
      );
  }

  /** A card merged: the streaks end, and a half-open try's merge closes the breaker. */
  merged(project: string, card: string): void {
    const s = this.read(project);
    if (s.openedAt !== null && s.trial === card) {
      this.close(project, `${card}, its half-open try, merged`);
      return;
    }
    this.save(project, { ...s, redCi: 0, reviewExhausted: 0, blocked: 0 });
  }

  /** A card left its run without a verdict (back to Ready, cancelled): if it was the half-open try, another may try. */
  left(project: string, card: string): void {
    const s = this.read(project);
    if (s.trial === card) this.save(project, { ...s, trial: null });
  }

  /** Close the breaker; false when it was closed already. */
  close(project: string, why: string): boolean {
    const s = this.read(project);
    if (s.openedAt === null) return false;
    this.save(project, { ...CLOSED });
    this.d.event({ kind: "closed", project, why, at: this.d.now().toISOString() });
    return true;
  }

  private open(project: string, cause: string, again = false): void {
    const s = this.read(project);
    const limits = this.d.settings();
    const max = limits.maxCoolDownMinutes * 60_000;
    const coolDownMs = Math.min(
      again && s.coolDownMs ? s.coolDownMs * 2 : limits.coolDownMinutes * 60_000,
      max,
    );
    const now = this.d.now();
    const halfOpenAt = new Date(now.getTime() + coolDownMs).toISOString();
    this.save(project, {
      ...CLOSED,
      cause,
      openedAt: now.toISOString(),
      halfOpenAt,
      coolDownMs,
    });
    this.d.event({ kind: "opened", project, cause, at: now.toISOString(), halfOpenAt });
  }
}
