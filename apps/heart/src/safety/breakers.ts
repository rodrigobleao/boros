import type { BreakerView, Settings } from "@boros/shared";
import { z } from "zod";
import type { BlockCause } from "../pipeline/recovery";
import type { KvStore } from "./kill-switch";

/** A card's code failures within the window: one entry per card, however often its CI was red (FIX-248). */
const Failure = z.object({
  card: z.string(),
  /** The last code failure: the window counts from it. */
  at: z.string(),
  /** The failing tests its red runs named (empty when they named only jobs and steps). */
  tests: z.array(z.string()),
});
type Failure = z.infer<typeof Failure>;

const Stored = z.object({
  cause: z.string().nullable(),
  openedAt: z.string().nullable(),
  halfOpenAt: z.string().nullable(),
  /** The cool-down of the last opening, which a failed half-open try doubles. */
  coolDownMs: z.number().nullable(),
  trial: z.string().nullable(),
  /** Code failures within the window; a breaker stored before FIX-248 has none (its streak counters are dropped). */
  failures: z.array(Failure).default([]),
});
type Stored = z.infer<typeof Stored>;

const CLOSED: Stored = {
  cause: null,
  openedAt: null,
  halfOpenAt: null,
  coolDownMs: null,
  trial: null,
  failures: [],
};

/** A red run the CI classifier called a code failure, of failures not all known flaky (FIX-248). */
export interface CodeFailure {
  /** The failing tests it names; empty when it names only jobs and steps, which says nothing about the same test. */
  tests: string[];
}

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
 * Each project's circuit breaker (HEART-36, FIX-248): only a systemic signal opens it: code failures on
 * `codeFailureCards` distinct cards within the window, the same failing test on `sameFailureCards` cards, or a red
 * main. A card's repeated failures count once; infrastructure, cancelled and known-flaky runs never reach it. While
 * open no new card starts; after its cool-down exactly one card starts (half-open), whose merge closes it and whose
 * failure opens it again with double the cool-down. Kept in the kv table, so it survives a restart.
 */
export class Breakers {
  constructor(private readonly d: BreakerDeps) {}

  private key(project: string): string {
    return `safety.breaker.${project}`;
  }

  private read(project: string): Stored {
    const raw = this.d.kv.get(this.key(project));
    if (!raw) return { ...CLOSED };
    try {
      const parsed = Stored.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : { ...CLOSED };
    } catch {
      // Written by the heart: unreadable only if corrupted, and a closed breaker then is what a restart would see.
      return { ...CLOSED };
    }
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

  /** The cards whose code failures count now, oldest first. */
  counted(project: string): string[] {
    return this.recent(this.read(project)).map((f) => f.card);
  }

  /** A card started: in a half-open breaker it is the one try. */
  started(project: string, card: string): void {
    const s = this.read(project);
    if (this.view(project).state !== "half_open" || s.trial) return;
    this.save(project, { ...s, trial: card });
    this.d.event({ kind: "half_open", project, card, at: this.d.now().toISOString() });
  }

  /** A card's CI is green again: its earlier failures were its own and are fixed, so they count no more. */
  passed(project: string, card: string): void {
    const s = this.read(project);
    if (!s.failures.some((f) => f.card === card)) return;
    this.save(project, { ...s, failures: s.failures.filter((f) => f.card !== card) });
  }

  /** A red run of a card that the classifier called a code failure (FIX-248): counted once per card. */
  codeFailure(project: string, card: string, failure: CodeFailure): void {
    const s = this.read(project);
    // An open breaker holds new cards already; its half-open try's failure is told by blocked().
    if (s.openedAt !== null) return;
    const at = this.d.now().toISOString();
    const recent = this.recent(s);
    const own = recent.find((f) => f.card === card);
    const mine: Failure = {
      card,
      at,
      tests: [...new Set([...(own?.tests ?? []), ...failure.tests])].sort(),
    };
    const failures = [...recent.filter((f) => f.card !== card), mine];
    this.save(project, { ...s, failures });
    const limits = this.d.settings();
    const same = sameTest(failures, limits.sameFailureCards);
    if (same)
      this.open(
        project,
        `the same failing test on ${same.cards.length} cards (${same.cards.join(", ")}): ${same.test}`,
      );
    else if (failures.length >= limits.codeFailureCards)
      this.open(
        project,
        `code failures on ${failures.length} cards within ${limits.windowMinutes} minutes (${failures.map((f) => f.card).join(", ")})`,
      );
  }

  /**
   * The project's main is red (FIX-110's incident): the breaker opens, half-open at once, so the incident's critical
   * fix (the only card a red main lets start) is its one try: its merge closes the breaker, its failure reopens it.
   */
  mainRed(project: string, why: string): void {
    if (this.read(project).openedAt !== null) return;
    this.open(project, why, false, 0);
  }

  /** A card was blocked for `cause`: when it was the half-open try, the breaker opens again for twice as long. */
  blocked(project: string, card: string, cause: BlockCause): void {
    const s = this.read(project);
    if (s.openedAt !== null && s.trial === card)
      this.open(project, `${card}, its half-open try, was blocked (${cause})`, true);
  }

  /** A card merged: a half-open try's merge closes the breaker; any merged card's failures count no more. */
  merged(project: string, card: string): void {
    const s = this.read(project);
    if (s.openedAt !== null && s.trial === card) {
      this.close(project, `${card}, its half-open try, merged`);
      return;
    }
    this.passed(project, card);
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

  /** The failures within the window. */
  private recent(s: Stored): Failure[] {
    const since = this.d.now().getTime() - this.d.settings().windowMinutes * 60_000;
    return s.failures.filter((f) => Date.parse(f.at) > since);
  }

  /**
   * Open the breaker. `again`: a failed half-open try doubles the last cool-down. `coolDownMs` overrides the
   * cool-down of this opening (0: half-open at once), while the stored one stays the setting's, for a later doubling.
   */
  private open(project: string, cause: string, again = false, coolDownMs?: number): void {
    const s = this.read(project);
    const limits = this.d.settings();
    const max = limits.maxCoolDownMinutes * 60_000;
    const stored = Math.min(again && s.coolDownMs ? s.coolDownMs * 2 : limits.coolDownMinutes * 60_000, max);
    const now = this.d.now();
    const halfOpenAt = new Date(now.getTime() + (coolDownMs ?? stored)).toISOString();
    this.save(project, {
      ...CLOSED,
      cause,
      openedAt: now.toISOString(),
      halfOpenAt,
      coolDownMs: stored,
    });
    this.d.event({ kind: "opened", project, cause, at: now.toISOString(), halfOpenAt });
  }
}

/** A failing test named on at least `cards` distinct cards, with them; null when there is none. */
function sameTest(failures: Failure[], cards: number): { test: string; cards: string[] } | null {
  const by = new Map<string, string[]>();
  for (const f of failures) for (const t of f.tests) by.set(t, [...(by.get(t) ?? []), f.card]);
  for (const [test, on] of [...by].sort(([a], [b]) => a.localeCompare(b)))
    if (on.length >= cards) return { test, cards: on };
  return null;
}
