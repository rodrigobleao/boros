import type { BreakerView, Card, Settings } from "@boros/shared";
import { z } from "zod";
import type { BlockCause } from "../pipeline/recovery";
import { anyOverlap, parseScope } from "../scheduler/scope";
import type { KvStore } from "./kill-switch";

/** A card's code failures within the window: one entry per card, however often its CI was red (FIX-248). */
const Failure = z.object({
  card: z.string(),
  /** The last code failure: the window counts from it. */
  at: z.string(),
  /** The failing tests its red runs named (empty when they named only jobs and steps). */
  tests: z.array(z.string()),
  /** The card's repository and write scope (FIX-249): where its failure lies. Absent before FIX-249. */
  repo: z.string().default(""),
  scope: z.array(z.string()).default([]),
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
  /** The failures that opened it (FIX-249), kept for the diagnosis while the window moves on. */
  opening: z.array(Failure).default([]),
  /**
   * The failing area (FIX-249): `repo:glob` scopes of the failing tests and of the failing cards. While open, a card
   * whose write scope cannot touch it starts once the breaker is diagnosed; empty: every card is held.
   */
  area: z.array(z.string()).default([]),
  /** When the breaker's diagnosis is due (again), or null: none is (a red main's opening, or diagnosed). */
  diagnoseAt: z.string().nullable().default(null),
  /** What the diagnosis found and did, once diagnosed. */
  diagnosis: z.object({ kind: z.string(), summary: z.string(), action: z.string() }).nullable().default(null),
  /**
   * When the half-open try's CI first failed on the breaker's failing signature (FIX-265), with the test it failed, or
   * null: a try that stays red on it for the cool-down counts as failed, since it cannot pass until that test is fixed.
   */
  trialRed: z.object({ at: z.string(), test: z.string() }).nullable().default(null),
  /**
   * The tries an end other than done freed (boros#1428), oldest first: closing a running card as done cancels its run
   * first, so its done comes after its cancel and still closes the breaker, also after later tries were freed too.
   */
  freed: z.array(z.string()).default([]),
  /**
   * Whether a red main opened it (boros#1451): such a breaker closes as soon as main reads red no more, whatever its
   * half-open try is doing. A reopening after a failed try keeps it.
   */
  mainRed: z.boolean().default(false),
});
type Stored = z.infer<typeof Stored>;
export type StoredFailure = z.infer<typeof Failure>;
export type StoredDiagnosis = NonNullable<Stored["diagnosis"]>;

const CLOSED: Stored = {
  cause: null,
  openedAt: null,
  halfOpenAt: null,
  coolDownMs: null,
  trial: null,
  failures: [],
  opening: [],
  area: [],
  diagnoseAt: null,
  diagnosis: null,
  trialRed: null,
  freed: [],
  mainRed: false,
};

/** The title the diagnosis gives the FIX card it files for a test failing on several cards (breaker-diagnosis.ts). */
export const TEST_FIX_TITLE = "Breaker: a test fails on several cards: ";

/** A red run the CI classifier called a code failure, of failures not all known flaky (FIX-248). */
export interface CodeFailure {
  /** The failing tests it names; empty when it names only jobs and steps, which says nothing about the same test. */
  tests: string[];
  /** The card's repository and write scope, when known: the failing area includes them (FIX-249). */
  repo?: string;
  scope?: string[];
}

/**
 * What a card-level hold reads of a card (FIX-249); its title and type, when given, tell the FIX card the diagnosis
 * filed for the failing test (FIX-265).
 */
export type HeldCard = Pick<Card, "id" | "repo" | "writeScope" | "risk" | "tokenBudget" | "createdAt"> &
  Partial<Pick<Card, "title" | "type">>;

/** What the diagnosis of an open breaker reads (FIX-249). */
export interface DueDiagnosis {
  cause: string;
  openedAt: string;
  failures: StoredFailure[];
}

type Shipped = Settings["safety"]["breakers"];
/** The breaker's settings; those FIX-249 added may be absent in hand-built settings, and default then. */
export type BreakerSettings = Omit<Shipped, "scopedHold" | "diagnosisRetryMinutes"> &
  Partial<Pick<Shipped, "scopedHold" | "diagnosisRetryMinutes">>;

/** Something a breaker did, for the digest and the notification. */
export type BreakerEvent =
  | { kind: "opened"; project: string; cause: string; at: string; halfOpenAt: string }
  | { kind: "half_open"; project: string; card: string; at: string }
  | { kind: "closed"; project: string; why: string; at: string }
  | { kind: "diagnosed"; project: string; diagnosis: StoredDiagnosis; at: string };

/**
 * What became of a half-open try's card (boros#1428): `live` while its run may still merge, `merged` (done, with its
 * merge recorded), `done` (done with no merge of it recorded: already satisfied, closed as done, or a merge boros did
 * not see), `blocked`, `ended` (cancelled, back in the backlog, gone from the board), or `unknown` while the
 * project's cards are not known yet.
 */
export type TrialFate = "live" | "merged" | "done" | "blocked" | "ended" | "unknown";

/** The fates that settle a half-open try. */
export type TrialEnd = Exclude<TrialFate, "live" | "unknown">;

/**
 * The block causes of a CI that failed on infrastructure (boros#1421's classification: cancelled, a GitHub 5xx, a lost
 * runner) rather than on the change (boros#1451): a half-open try blocked for one of them is freed, never failed.
 */
const INFRA_CAUSES: ReadonlySet<BlockCause> = new Set<BlockCause>(["ci_infrastructure", "ci_cancelled"]);

/** Whether a fate ends with the card done, which closes the breaker. */
function isDone(fate: TrialFate): fate is "merged" | "done" {
  return fate === "merged" || fate === "done";
}

export interface BreakerDeps {
  kv: KvStore;
  now: () => Date;
  settings: () => BreakerSettings;
  /** Told each opening, half-open start and closing. */
  event: (e: BreakerEvent) => void;
  /** What became of a half-open try's card, for the reconcile (boros#1428); absent: the breaker never reconciles. */
  trialFate?: (project: string, card: string) => TrialFate;
  /**
   * Whether the project's main is red now (an open incident; an infrastructure failure on main is not one), for the
   * breaker a red main opened (boros#1451); absent: such a breaker waits for its half-open try, as before.
   */
  mainRed?: (project: string) => boolean;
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
    this.settleMain(project);
    this.settleTrial(project);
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
    if (!v.trial) return null;
    const red = this.read(project).trialRed;
    const failing = red
      ? `, red on ${red.test} since ${red.at} (it counts as failed at ${this.trialFailsAt(red.at)})`
      : "";
    return `its circuit breaker is half-open: ${v.trial} is its one try${failing}`;
  }

  /**
   * Why this Ready card may not start now (FIX-249), or null. Once the breaker is diagnosed and `scopedHold` is on, a
   * card whose write scope cannot touch the failing area starts while it is open; one that can is held. Half-open, the
   * one try is the smallest low-risk Ready card that touches the area (`ready`: the project's Ready cards); when no
   * such card is Ready, or no area is known, the first card that starts is the try, as before.
   */
  holdCard(project: string, card: HeldCard, ready: readonly HeldCard[]): string | null {
    const v = this.view(project);
    if (v.state === "closed") return null;
    const s = this.read(project);
    // The FIX card filed for the failing test fixes what holds every other card: it starts, open or half-open (FIX-265).
    if (this.isTestFix(s, card)) return null;
    if (!this.touches(s, card)) return null;
    const area = this.scoped(s)
      ? ` (${card.id}'s write scope can touch the failing area: ${s.area.join(", ")})`
      : "";
    if (v.state === "open") return `${this.hold(project) ?? ""}${area}`;
    if (v.trial) return v.trial === card.id ? null : `${this.hold(project) ?? ""}${area}`;
    const trial = this.trialOf(s, ready);
    if (!trial || trial.id === card.id) return null;
    return `its circuit breaker is half-open: ${trial.id}, the smallest low-risk Ready card that touches the failing area, is its one try`;
  }

  /** The half-open try among the Ready cards: the smallest low-risk one that touches the failing area, or null. */
  trialCard(project: string, ready: readonly HeldCard[]): HeldCard | null {
    return this.trialOf(this.read(project), ready);
  }

  private trialOf(s: Stored, ready: readonly HeldCard[]): HeldCard | null {
    // No failing area known (a red main's opening, failures naming no repository): the first card to start tries.
    if (s.area.length === 0) return null;
    const candidates = ready.filter((c) => c.risk === "low" && this.touchesArea(s, c));
    return (
      [...candidates].sort(
        (a, b) =>
          a.tokenBudget - b.tokenBudget ||
          a.writeScope.length - b.writeScope.length ||
          a.createdAt.localeCompare(b.createdAt) ||
          a.id.localeCompare(b.id),
      )[0] ?? null
    );
  }

  /** Whether the hold is scoped to the failing area now: the setting is on, the area known and the breaker diagnosed. */
  private scoped(s: Stored): boolean {
    return (this.d.settings().scopedHold ?? true) && s.area.length > 0 && s.diagnosis !== null;
  }

  /** Whether a card's write scope can touch the failing area, as far as the hold goes: every card when unscoped. */
  private touches(s: Stored, card: HeldCard): boolean {
    return !this.scoped(s) || this.touchesArea(s, card);
  }

  private touchesArea(s: Stored, card: HeldCard): boolean {
    if (s.area.length === 0) return true;
    const area = s.area.map((a) => parseScope(a, card.repo));
    return anyOverlap(
      card.writeScope.map((w) => parseScope(w, card.repo)),
      area,
    );
  }

  /** Whether a card is the FIX card the diagnosis filed for one of the opening's failing tests (FIX-265). */
  private isTestFix(s: Stored, card: HeldCard): boolean {
    if (card.title === undefined || (card.type !== undefined && card.type !== "fix")) return false;
    const title = card.title;
    return s.opening.some((f) => f.tests.some((t) => `${TEST_FIX_TITLE}${t}`.slice(0, 200) === title));
  }

  /** When a half-open try red on the failing signature since `at` counts as failed: after the cool-down (FIX-265). */
  private trialFailsAt(at: string): string {
    return new Date(Date.parse(at) + this.d.settings().coolDownMinutes * 60_000).toISOString();
  }

  /**
   * A half-open try whose CI has failed the breaker's failing test for the cool-down cannot pass until that test is
   * fixed (FIX-265, 2026-12-12: FIX-211 stayed in review red on it): it counts as failed, and the breaker opens again
   * for twice as long with no try, so the slot frees for another card.
   */
  private settleTrial(project: string): void {
    const s = this.read(project);
    if (s.openedAt === null || s.trial === null || s.trialRed === null) return;
    const due = this.trialFailsAt(s.trialRed.at);
    if (Date.parse(due) > this.d.now().getTime()) return;
    this.open(
      project,
      `${s.trial}, its half-open try, failed ${s.trialRed.test} since ${s.trialRed.at}, as the cards that opened it did`,
      true,
    );
  }

  /** Whether this breaker was opened by a red main that reads red no more (boros#1451). */
  private mainGreen(project: string, s: Stored): boolean {
    return s.openedAt !== null && s.mainRed && this.d.mainRed !== undefined && !this.d.mainRed(project);
  }

  /**
   * A breaker a red main opened closes at once when main reads green again (boros#1451): the cause is gone, so its
   * half-open try has nothing left to prove (2026-12-18: FIX-299 boros#1419 kept it shut after a re-run turned main
   * green). Returns whether it closed.
   */
  private settleMain(
    project: string,
    why = `main of ${project} is green again, so the red main that opened it is gone`,
  ): boolean {
    if (!this.mainGreen(project, this.read(project))) return false;
    return this.close(project, why);
  }

  /** Whether the breaker is not closed: the project's eat waits for it rather than ending. */
  isOpen(project: string): boolean {
    return this.read(project).openedAt !== null;
  }

  /** The cards whose code failures count now, oldest first. */
  counted(project: string): string[] {
    return this.recent(this.read(project)).map((f) => f.card);
  }

  /**
   * A card started: in a half-open breaker it is the one try, when it touches the failing area or none of the Ready
   * cards does (FIX-249); a card the scoped hold lets through is not.
   */
  started(project: string, card: string, held?: HeldCard, ready: readonly HeldCard[] = []): void {
    const s = this.read(project);
    if (this.view(project).state !== "half_open" || s.trial) return;
    if (held && !this.touchesArea(s, held) && ready.some((c) => c.id !== card && this.touchesArea(s, c)))
      return;
    this.save(project, { ...s, trial: card });
    this.d.event({ kind: "half_open", project, card, at: this.d.now().toISOString() });
  }

  /** A card's CI is green again: its earlier failures were its own and are fixed, so they count no more. */
  passed(project: string, card: string): void {
    const s = this.read(project);
    const red = s.trial === card && s.trialRed !== null;
    if (!red && !s.failures.some((f) => f.card === card)) return;
    this.save(project, {
      ...s,
      failures: s.failures.filter((f) => f.card !== card),
      trialRed: red ? null : s.trialRed,
    });
  }

  /** A red run of a card that the classifier called a code failure (FIX-248): counted once per card. */
  codeFailure(project: string, card: string, failure: CodeFailure): void {
    const s = this.read(project);
    // An open breaker holds new cards already; its half-open try's failure is told by blocked(), or by staying red on
    // the failing signature (FIX-265), which is remembered here.
    if (s.openedAt !== null) {
      const failing = new Set(s.opening.flatMap((f) => f.tests));
      const test = failure.tests.find((t) => failing.has(t));
      if (s.trial === card && s.trialRed === null && test)
        this.save(project, { ...s, trialRed: { at: this.d.now().toISOString(), test } });
      return;
    }
    const at = this.d.now().toISOString();
    const recent = this.recent(s);
    const own = recent.find((f) => f.card === card);
    const mine: Failure = {
      card,
      at,
      tests: [...new Set([...(own?.tests ?? []), ...failure.tests])].sort(),
      repo: failure.repo ?? own?.repo ?? "",
      scope: failure.scope ?? own?.scope ?? [],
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
    this.open(project, why, false, 0, false, true);
  }

  /**
   * A card was blocked for `cause`: when it was the half-open try, the breaker opens again for twice as long. Not when
   * a red main opened it and main is green now: the try counts as a success and the breaker closes, whatever the stop
   * (a FIX card ending no_changes since a re-run already turned main green, boros#1451). A try blocked for CI
   * infrastructure says nothing of the change: it is freed, so another card may try (boros#1451).
   */
  blocked(project: string, card: string, cause: BlockCause): void {
    const s = this.read(project);
    if (s.openedAt === null || s.trial !== card) return;
    if (this.settleMain(project, trialOnGreenMain(project, card, cause))) return;
    if (INFRA_CAUSES.has(cause)) this.free(project, s, card);
    else this.open(project, `${card}, its half-open try, was blocked (${cause})`, true);
  }

  /** Free the half-open try: another card may try, and a later done of this one still closes the breaker. */
  private free(project: string, s: Stored, card: string): void {
    this.save(project, {
      ...s,
      trial: null,
      trialRed: null,
      freed: [...s.freed.filter((c) => c !== card), card],
    });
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

  /**
   * A card left its run without a verdict (back to Ready, cancelled): if it was the half-open try, another may try. A
   * freed try back in Ready is an ordinary card again: a later done of it says nothing of the breaker.
   */
  left(project: string, card: string): void {
    const s = this.read(project);
    if (s.trial === card) this.save(project, { ...s, trial: null, trialRed: null });
    else if (s.freed.includes(card)) this.save(project, { ...s, freed: s.freed.filter((c) => c !== card) });
  }

  /**
   * A half-open try's card ended without its merge being told (boros#1428): done closes the breaker as a merge does,
   * also when an earlier cancel of its run freed it (whatever tries were freed since); blocked opens it again; any
   * other end (cancelled, back in the backlog, gone from the board) frees the try, as left() does, so another card may
   * try. The closing reason says only what is known: a merge recorded, or none recorded.
   */
  ended(project: string, card: string, fate: TrialEnd): void {
    const s = this.read(project);
    if (s.openedAt === null) return;
    if (isDone(fate) && (s.trial === card || s.freed.includes(card))) {
      this.close(
        project,
        fate === "merged"
          ? `${card}, its half-open try, merged`
          : `${card}, its half-open try, ended done with no merge of it recorded`,
      );
      return;
    }
    if (s.trial !== card) return;
    if (fate === "blocked") {
      if (!this.settleMain(project, trialOnGreenMain(project, card, null)))
        this.open(project, `${card}, its half-open try, was blocked`, true);
    } else if (fate === "ended") this.free(project, s, card);
  }

  /**
   * Settle a half-open try whose card is no longer live (boros#1428), from what the card is now: the event log's
   * consumer runs it on each terminal status change and board listing, the tick for every project, so a missed event
   * never leaves the breaker half-open naming a finished card. A freed try that is done now closes it too, whether or
   * not another card took the try meanwhile: the cancelled run's end starts the next card before its done is recorded.
   */
  reconcile(project: string): void {
    if (this.settleMain(project)) return;
    const s = this.read(project);
    if (s.openedAt === null || !this.d.trialFate) return;
    for (const card of s.freed) {
      const fate = this.d.trialFate(project, card);
      if (isDone(fate)) {
        this.ended(project, card, fate);
        return;
      }
    }
    if (s.trial === null) return;
    const fate = this.d.trialFate(project, s.trial);
    if (fate !== "live" && fate !== "unknown") this.ended(project, s.trial, fate);
  }

  /** The diagnosis due now of an open breaker (FIX-249), or null. */
  dueDiagnosis(project: string): DueDiagnosis | null {
    const s = this.read(project);
    if (s.openedAt === null || s.diagnoseAt === null || s.cause === null) return null;
    if (Date.parse(s.diagnoseAt) > this.d.now().getTime()) return null;
    return { cause: s.cause, openedAt: s.openedAt, failures: s.opening };
  }

  /**
   * Record the diagnosis of the opening at `openedAt` (null: not diagnosed yet) and when to diagnose again (null:
   * never). `trial`: the card that must be the one try (a red main's critical fix), half-open at once. Told only when
   * the diagnosis changed. Nothing when the breaker closed or opened again meanwhile.
   */
  diagnosed(
    project: string,
    openedAt: string,
    diagnosis: StoredDiagnosis | null,
    again: string | null,
    opts: { trial?: string } = {},
  ): void {
    const s = this.read(project);
    if (s.openedAt !== openedAt) return;
    const now = this.d.now().toISOString();
    const halfOpenAt = opts.trial && (s.halfOpenAt === null || s.halfOpenAt > now) ? now : s.halfOpenAt;
    this.save(project, {
      ...s,
      diagnosis: diagnosis ?? s.diagnosis,
      diagnoseAt: again,
      halfOpenAt,
      trial: opts.trial ?? s.trial,
    });
    const changed =
      diagnosis !== null &&
      (s.diagnosis?.kind !== diagnosis.kind || s.diagnosis.summary !== diagnosis.summary);
    if (changed) this.d.event({ kind: "diagnosed", project, diagnosis, at: now });
  }

  /** The diagnosis of the open breaker, or null. */
  diagnosis(project: string): StoredDiagnosis | null {
    const s = this.read(project);
    return s.openedAt === null ? null : s.diagnosis;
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
  private open(
    project: string,
    cause: string,
    again = false,
    coolDownMs?: number,
    diagnose = true,
    mainRed = false,
  ): void {
    const s = this.read(project);
    // The failures that opened it: the window's, or for a reopening the ones the first opening kept.
    const opening = again ? s.opening : this.recent(s);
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
      opening,
      area: areaOf(opening),
      // A red main's opening is diagnosed already: its incident is the action. A reopening keeps its diagnosis.
      diagnoseAt: diagnose && !(again && s.diagnosis) ? now.toISOString() : null,
      diagnosis: again ? s.diagnosis : null,
      mainRed: again ? s.mainRed : mainRed,
    });
    this.d.event({ kind: "opened", project, cause, at: now.toISOString(), halfOpenAt });
  }
}

/** Where a test lives: the file part of its name (`src/a.test.ts > a > works`), or null when it names none. */
export function testFile(test: string): string | null {
  const head = test.split(/\s+[>›]\s+/)[0]?.trim() ?? "";
  return /\.(test|spec|e2e)\.[cm]?[jt]sx?$/.test(head) ? head : null;
}

/** The failing area of failures: their tests' files and their cards' write scopes, as `repo:glob`, sorted. */
export function areaOf(failures: readonly StoredFailure[]): string[] {
  const out = new Set<string>();
  for (const f of failures) {
    if (f.repo === "") continue;
    for (const t of f.tests) {
      const file = testFile(t);
      if (file) out.add(`${f.repo}:${file}`);
    }
    for (const w of f.scope) {
      const scope = parseScope(w, f.repo);
      out.add(`${scope.repo}:${scope.glob}`);
    }
  }
  return [...out].sort();
}

/** Why a red main's breaker closes when its half-open try stopped (`cause`, when known) on a green main. */
function trialOnGreenMain(project: string, card: string, cause: BlockCause | null): string {
  const stop = cause ? ` ${cause}` : " blocked";
  return `${card}, its half-open try, ended${stop} while main of ${project} is green again: it counts as a success, since the red main that opened the breaker is gone`;
}

/** A failing test named on at least `cards` distinct cards, with them; null when there is none. */
function sameTest(failures: Failure[], cards: number): { test: string; cards: string[] } | null {
  const by = new Map<string, string[]>();
  for (const f of failures) for (const t of f.tests) by.set(t, [...(by.get(t) ?? []), f.card]);
  for (const [test, on] of [...by].sort(([a], [b]) => a.localeCompare(b)))
    if (on.length >= cards) return { test, cards: on };
  return null;
}
