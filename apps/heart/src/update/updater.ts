import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BOROS_SLUG, type EventName, type HeartUpdateResult, type Project } from "@boros/shared";
import { execa } from "execa";
import { z } from "zod";
import { Git } from "../git";
import { PNPM_INSTALL_ARGS } from "./deploy-guard";
import { logMove, moveLogPath } from "./move-log";
import {
  blockedReleases,
  blockRelease,
  fetchTags,
  headTag,
  isNewer,
  localTags,
  newestRelease,
  prepareRelease,
  RELEASE_STAGING_DIR,
  withReleaseLock,
} from "./release-checkout";
import { type LaunchdService, relaunchDetached, switchService } from "./service";
import { isDependencyChange } from "./supervisor-change";
import { UrgencyStore } from "./urgency";

/** Written before an update restart; read by the next heart at boot (see deploy-guard.ts). */
export interface DeployRecord {
  from: string;
  to: string;
  at: string;
  /** Boots of the new version that did not reach "healthy" yet. */
  attempts: number;
  /**
   * How the heart moved: along main (ADR 0014), from one release tag to another in the release checkout, or from
   * main to the release checkout (ADR 0042). Absent in records of older hearts: main.
   */
  channel?: "main" | "release" | "migration";
  /** The release tags, when the heart runs releases. */
  fromTag?: string | null;
  toTag?: string;
  /** After a migration: the agent whose plist was pointed at the release checkout, and its previous plist. */
  service?: LaunchdService & { backup: string };
}

export const DEPLOY_FILE = "deploy.json";

/** A release refused for good because it did not install, load or build (handed to `handRefusals`, HEART-96). */
export interface Refusal {
  /** The commit the heart keeps running. */
  from: string;
  /** The refused commit. */
  to: string;
  /** Its tag, or its short commit. */
  name: string;
  /** The step that failed, in one line. */
  step: string;
  /** What that step printed. */
  log: string;
}

/** What the heart knows about the version it refused, beside `update.blocked` (its commit). */
const BLOCKED_FACTS_KEY = "update.blockedFacts";
const BlockedFacts = z.object({
  name: z.string(),
  running: z.string().nullable(),
  why: z.string(),
  since: z.string(),
});
type BlockedFacts = z.infer<typeof BlockedFacts>;

/** A version boros refused to run, or rolled back from: it keeps running an older one until a newer version (HEART-159). */
export interface BlockedUpdate {
  /** The refused commit. */
  commit: string;
  /** Its tag, or its short commit. */
  name: string;
  /** The version the heart keeps running instead; null when an older heart recorded it. */
  running: string | null;
  /** The step that failed, in one line; null when unknown. */
  why: string | null;
  /** When it was refused (ISO); null when unknown. */
  since: string | null;
}

/**
 * Record that boros refuses version `commit` (a failed install, load or build, or a rollback): the updater never
 * moves to it again, and the update's state says so until a newer version runs.
 */
export function recordBlocked(
  kvSet: (key: string, value: string) => void,
  b: { commit: string; name: string; running: string | null; why: string; at: Date },
): void {
  kvSet("update.blocked", b.commit);
  const facts: BlockedFacts = {
    name: b.name,
    running: b.running,
    why: b.why.split("\n")[0]?.slice(0, 200) ?? "",
    since: b.at.toISOString(),
  };
  kvSet(BLOCKED_FACTS_KEY, JSON.stringify(facts));
}

/** How a heart on the release checkout lags behind the newest release, and since when (HEART-159). */
export interface ReleaseLag {
  /** The release the heart runs; null when its checkout is on no tag. */
  running: string | null;
  /** The newest release tag, blocked or not. */
  newest: string;
  /** Since when the heart has been seen behind `newest` (ms). */
  since: number;
}
const RELEASE_LAG_KEY = "update.releaseLag";
const StoredLag = z.object({ newest: z.string(), since: z.number() });

/**
 * How many times a release may fail to install, load or build before it is blocked for good. A single failure can be
 * the machine's (a cold first load under load, a killed process), not the release's: it is tried again an hour later.
 */
export const RELEASE_TRIES = 3;
const RETRY_MS = 3_600_000;
/**
 * How long past the drain deadline the turn gate stays closed at most: the restart comes right after the deadline,
 * and a gate that outlives a restart that never comes would hold every card (HEART-118).
 */
const PARK_MARGIN_MS = 5 * 60_000;
/** How long a due update waits for work a restart cannot checkpoint before the heart stops feeding it (FIX-256). */
const DEFAULT_MAX_WAIT_MS = 60 * 60_000;
/** A boot that stays up this long is healthy. */
export const HEALTHY_AFTER_MS = 120_000;
/** How long the heart waits for the relaunch to stop it before it exits by itself. */
export const RELAUNCH_GRACE_MS = 60_000;

/** Why moving to the release checkout at `tag` restarts the agent sessions; null when they keep running. */
export type MoveCheck = (tag: string) => Promise<string | null>;

/**
 * Changes that make an update due, collected for a while before the heart drains: merges every few minutes then cost
 * one restart per window instead of one each, and cards keep starting meanwhile.
 */
export interface Batch {
  /** When the first change of the batch was seen (ms). */
  since: number;
  /** When the drain starts unless something urgent starts it earlier (ms). */
  applyAt: number;
  /** Changes collected: merges into boros, or a checkout moved by something else. */
  merges: number;
}

/** Files whose change applies at the next safe point, without waiting for the window: the update and recovery code. */
export const URGENT_PATHS: ReadonlyArray<(file: string) => boolean> = [
  (f) => f.startsWith("apps/heart/src/update/"),
  (f) => f === "apps/heart/src/pipeline/recovery.ts",
];

/** An update that replaces the session supervisor, waiting for running work to end; no new card or interview starts. */
export interface Drain {
  /** When the update became due (ms). */
  since: number;
  /** When running cards are checkpointed so the restart goes ahead (ms). */
  deadline: number;
}

export interface UpdaterDeps {
  /** The boros checkout the heart runs from. */
  repoDir: string;
  home: string;
  /** Work runs that a restart would interrupt: a card, a rescue, an adoption or a merge. */
  busy: () => boolean;
  /**
   * Work that cannot be checkpointed (a merge, a card in review, a rescue, an adoption): the restart waits for it even
   * past the drain deadline. Defaults to `busy`, so nothing is ever checkpointed.
   */
  unsafe?: () => boolean;
  /** Names the work `unsafe` reports ("boros/BOR-1", "a merge"): what the update waited for. */
  blockers?: () => string[];
  /**
   * Whether some running agent turn has not ended yet: the drain waits for it, at most until its deadline (HEART-118).
   * It never waits for cards to finish: between turns they are checkpointed and resume after the restart. Defaults
   * to true (the drain lasts until its deadline).
   */
  turning?: () => boolean;
  /**
   * Stop agents from starting new turns while the update drains (`maxMs`: for at most that long), or let them start
   * again (`null`) when the update does not restart after all (HEART-118).
   */
  parkTurns?: (maxMs: number | null) => void;
  /** How long changes are collected before the drain starts (ms). Defaults to 0: the drain starts at once. */
  batchMs?: () => number;
  /**
   * Whether a Head turn is under way in this process (boros#1717): an update that ends Head sessions waits for it, at
   * most `headWaitMs`, once the cards' drain is over.
   */
  headTurning?: () => boolean;
  /**
   * Hold new Head turns (`true`) while an update that ends Head sessions waits for the ones under way, or let them start
   * again (`false`) when the update does not restart after all. A message sent meanwhile is stored for after the restart.
   */
  holdHeads?: (held: boolean) => void;
  /** How long an update that ends Head sessions waits for a Head turn under way (ms). Defaults to 5 minutes. */
  headWaitMs?: () => number;
  /**
   * Keeps the work of every running card so it resumes after the restart; called right before it. Turns still under
   * way past the drain deadline are aborted first.
   */
  checkpoint?: () => Promise<void>;
  /** How long running agent turns may keep the update waiting before they are aborted and checkpointed (ms). Defaults to 10 minutes. */
  drainMs?: () => number;
  /**
   * Whether updating from commit `from` to `to` replaces the session supervisor (ADR 0058). Only then does the update
   * drain and checkpoint running work; otherwise the sessions keep running in the supervisor and the restarted heart
   * attaches to them again. Defaults to always: sessions that run in the heart's own process end with it.
   */
  replacesSupervisor?: (from: string, to: string) => Promise<boolean>;
  /** Stops the session supervisor right before a restart that replaces it: the next heart starts the new one. */
  stopSupervisor?: () => Promise<void>;
  /** The clock, in ms. Tests replace it. */
  now?: () => number;
  /** How long to wait between looks at unsafe work before the restart. Tests set 0. */
  settleEveryMs?: number;
  notify: (event: EventName, title: string, body: string, url?: string) => void;
  kvGet: (key: string) => string | null;
  kvSet: (key: string, value: string) => void;
  /** Ends the process; launchd (KeepAlive) starts the new version. Tests replace it. */
  restart: () => void;
  /** Proves the new code loads before restarting into it. Tests replace it. */
  smoke?: (repoDir: string) => Promise<{ ok: boolean; output: string }>;
  /** Builds what the heart serves (the UI) from the new code. Tests replace it. */
  build?: (repoDir: string) => Promise<{ ok: boolean; output: string }>;
  /** How often to look for a checkout moved by something else than boros. Tests set 0. */
  checkEveryMs?: number;
  /** While the checkout cannot update, how often to fetch origin to see whether it is behind. Tests set 0. */
  fetchEveryMs?: number;
  /** Installs dependencies when the lockfile changed. Tests replace it. */
  install?: (repoDir: string) => Promise<{ ok: boolean; output: string }>;
  /**
   * The release checkout (ADR 0042, `~/.boros/release`). A heart running from it follows the newest `vX.Y.Z` tag and
   * ignores main; a heart running from another checkout moves there once a release tag exists.
   */
  releaseDir?: string;
  /** The heart's launchd agent, pointed at the release checkout by the move. Absent, a heart on main stays there. */
  service?: LaunchdService;
  /** Restarts the agent from its rewritten plist. Tests replace it. */
  relaunch?: (service: LaunchdService) => void;
  /** After a relaunch, how long to wait to be stopped by it before exiting. Tests set 0: at once. */
  relaunchGraceMs?: number;
}

/**
 * boros updates itself after its own merges (ADR 0014): it fast-forwards its checkout, installs dependencies if they
 * changed, proves the new code loads, and restarts. If the new version cannot load, it stays on the old one; if it
 * cannot stay up after the restart, the deploy guard rolls back.
 *
 * Changes are batched first (FIX-75): for `batchMs` after the first one cards keep starting, so merges every few
 * minutes restart the heart once per window. A critical card, a rescue or a change to the update or recovery code
 * skips the window, also after a restart that came before it applied (see UrgencyStore). Then the heart starts no new card or interview (see `holding`). An update of the heart alone
 * restarts at once (only work a restart cannot checkpoint holds it): the sessions run in the session supervisor and
 * the next heart attaches to them again (ADR 0058). An update that replaces the supervisor drains: no agent starts a
 * new turn, and the update runs as soon as every turn under way has ended (HEART-118); it never waits for cards to
 * finish, nor for a card waiting on the user. Past the drain deadline, turns still under way are aborted. Running
 * cards are checkpointed and resume their sessions after the restart, so a continuous eat never keeps boros on old
 * code (ADR 0038). Work a restart cannot checkpoint (a merge, a card in review) is always
 * waited for, but it holds new work only until the drain deadline (FIX-160): past it, cards start again while the
 * update stays pending. Once that work ends the heart holds again, so cards that reached review meanwhile get one more
 * window instead of postponing the update for ever.
 */
/** What a look for an update did: nothing, collected a change, waited for work, updated, asked a restart, or failed. */
export type UpdateOutcome = "idle" | "batched" | "waiting" | "current" | "restarting" | "failed";

export class Updater {
  private pending = false;
  private batchSince: number | null = null;
  private merges = 0;
  /** Why the batch applies without waiting for its window, or null. */
  private urgent: string | null = null;
  /** A merge since the changed files were last looked at. */
  private recheck = false;
  /** The commit something else moved the checkout to, found while work was running. */
  private moved: string | null = null;
  private drainSince: number | null = null;
  /** Since when Head turns are held for an update that ends Head sessions (ms); null while they start freely. */
  private headsSince: number | null = null;
  private updating = false;
  /** The steps of overlapping ticks run one at a time, in order. */
  private queue: Promise<unknown> = Promise.resolve();
  /** The restart was asked for: nothing new starts in this process any more. */
  private restarting = false;
  /** The commit this heart booted from: the code it runs, whatever the checkout says now. */
  private bootCommit: string | null = null;
  private lastCheck = 0;
  private lastFetch = 0;
  /** The release tag due: newer than the running one, or the first one a heart on main moves to. */
  private release: string | null = null;
  /** The release tag this heart booted on, when it runs from the release checkout. */
  private bootTag: string | null = null;
  /** After a move to the release checkout failed for a reason that may pass (clone, agent), when to try again. */
  private migrateAfter = 0;
  /** After a newer release failed a try that may pass, when the release checkout looks for it again. */
  private releaseAfter = 0;
  /** The commit the due update goes to, and whether it replaces the session supervisor; null until decided. */
  private plan: { to: string; replaces: boolean; why?: string } | null = null;
  /** The agent is being relaunched from the release checkout: this process updates nothing any more. */
  private relaunching = false;
  private moveCheck: MoveCheck | null = null;
  /** Since when a due update has been asked about without `maybeUpdate` completing (ms); null once it does. */
  private unreachedSince: number | null = null;
  /** The hold was given up on, and said so. */
  private released = false;
  /** The unsafe work the hold gave way to past the deadline; null while the heart holds. */
  private gaveWayTo: Set<string> | null = null;
  /** When the hold was taken again after giving way (ms); null: the window runs from the drain's start. */
  private heldAgain: number | null = null;
  /** What the pending update waited for past a deadline, and since when it was due: told with the restart. */
  private waited: { since: number; work: Set<string> } | null = null;
  private offline: () => boolean = () => false;
  /** How long a due update waits for unsafe work before new work is held for good, in ms (FIX-256). */
  private maxWaitMs = DEFAULT_MAX_WAIT_MS;
  /** One sentence on the tick step under way, for the stuck-update alert; empty until the heart says. */
  private tickNote: () => string = () => "";
  /** Takes a release refused for good; when it does, it tells the user instead of the updater (HEART-96). */
  private refusals: ((refusal: Refusal) => boolean) | null = null;
  /** One sentence on a release step running too long, for the stuck-update alert; empty when none (FIX-246). */
  private releaseNote: () => string = () => "";
  /** The commit of the release last proven in the staging checkout: it is not installed and loaded again. */
  private proven: string | null = null;
  private readonly stored: UrgencyStore;
  /** update_heart asked for an update now (HEART-157): what is due skips the batch window. */
  private asked = false;
  /** Why the last update did not apply, as told to the user; read by updateNow. */
  private lastWhy: string | null = null;
  /** The version the last restart onto new code goes to. */
  private restartingTo: string | null = null;

  constructor(private readonly d: UpdaterDeps) {
    this.stored = new UrgencyStore(d);
  }

  /**
   * A card or rescue was merged: update if it was boros's own repository. `urgent` says why it cannot wait for the
   * batch window (a critical card, a rescue).
   */
  merged(project: Project, urgent?: string): void {
    // A release checkout follows tags: merging into main never restarts the heart (ADR 0042).
    if (this.onRelease() || project.slug !== BOROS_SLUG) return;
    if (!project.repos.some((r) => resolve(r.path) === resolve(this.d.repoDir))) return;
    this.pending = true;
    this.collect();
    this.recheck = true;
    if (urgent) this.stored.mark(urgent);
    // An urgent merge the heart still does not run (a failed update) makes this one urgent too.
    this.urgent ??= urgent ?? this.stored.read()?.reason ?? null;
    // A newer commit may change the supervisor: decide again.
    if (this.plan && !this.plan.replaces) this.plan = null;
  }

  private collect(): void {
    this.merges++;
    if (this.batchSince === null) this.batchSince = this.now();
  }

  isPending(): boolean {
    return this.pending;
  }

  /** While offline the heart skips `maybeUpdate` on purpose: that time never counts against the tick. */
  watchConnection(offline: () => boolean): void {
    this.offline = offline;
  }

  /** Where the scheduling tick is (its step and for how long): the stuck-update alert says it (FIX-240). */
  watchTicks(describe: () => string): void {
    this.tickNote = describe;
  }

  /** A release step running too long (or abandoned past its deadline): the stuck-update alert names it (FIX-246). */
  watchReleases(describe: () => string): void {
    this.releaseNote = describe;
  }

  /**
   * How a move to the release checkout decides whether the running sessions survive it (ADR 0058). Without it the
   * move is treated as any update (`replacesSupervisor`).
   */
  checkMoves(check: MoveCheck): void {
    this.moveCheck = check;
  }

  /**
   * Who takes a release refused for good (the self-update culprit, HEART-96). When `take` returns true it tells the
   * user, and the updater sends no notification of its own; otherwise the updater's `heart.problem` goes out as before.
   */
  handRefusals(take: (refusal: Refusal) => boolean): void {
    this.refusals = take;
  }

  /**
   * Whether an update is draining or under way: the heart starts no new card or interview meanwhile (no backfill
   * since HEART-118). While the batch window is open it does not hold. Nor does it once the tick has not reached the
   * update for the whole drain deadline: a tick that fails or hangs before `maybeUpdate` would hold new work forever.
   * Nor while work a restart cannot checkpoint has outlived that deadline (see `yielding`).
   */
  holding(): boolean {
    if (this.restarting) return true;
    if (this.updating) return !this.yielding();
    return this.due() && !this.stalled() && !this.yielding();
  }

  /**
   * How long a due update may wait for work a restart cannot checkpoint (a card in review, a merge) while new work
   * keeps starting: past it the heart holds new cards and review rounds until the update applies (FIX-256).
   */
  limitWait(ms: number): void {
    this.maxWaitMs = ms;
  }

  /** Whether the update has waited past its limit: nothing new starts, and review rounds wait at the turn gate. */
  private pastLimit(): boolean {
    return (
      this.drainSince !== null && this.now() - this.drainSince >= Math.max(this.maxWaitMs, this.drainMs())
    );
  }

  /**
   * A due update past its drain deadline that has not applied yet, or null: since when it was due, its deadline, and
   * whether new work starts meanwhile (`yielding`, FIX-160) or is held until it applies (boros#1704).
   */
  overdue(): { since: number; deadline: number; yielding: boolean } | null {
    if (this.drainSince === null || this.updating || this.restarting) return null;
    const deadline = this.drainSince + this.drainMs();
    if (this.now() < deadline) return null;
    return { since: this.drainSince, deadline, yielding: this.yielding() };
  }

  /** What a pending update waits for past its deadline while new work starts, or null while it does not. */
  waitingPastDeadline(): string[] | null {
    return this.yielding() && this.gaveWayTo ? [...this.gaveWayTo] : null;
  }

  /**
   * Whether the hold is given up because work a restart cannot checkpoint outlived the drain deadline. It stays given
   * up while any of that work runs; then the heart holds again, for a new window of at least a minute.
   */
  private yielding(): boolean {
    if (this.drainSince === null || this.restarting) return false;
    if (this.pastLimit()) {
      // Cards that started meanwhile must not keep the update away for ever (FIX-256): hold, and let the work
      // under way end.
      this.gaveWayTo = null;
      return false;
    }
    const blocking = this.blocking();
    if (this.gaveWayTo !== null) {
      if (blocking.some((work) => this.gaveWayTo?.has(work))) return true;
      this.gaveWayTo = null;
      this.heldAgain = this.now();
      return false;
    }
    const deadline =
      this.heldAgain === null
        ? this.drainSince + this.drainMs()
        : this.heldAgain + Math.max(this.drainMs(), 60_000);
    if (blocking.length === 0 || this.now() < deadline) return false;
    this.gaveWayTo = new Set(blocking);
    this.waited ??= { since: this.drainSince, work: new Set() };
    for (const work of blocking) this.waited.work.add(work);
    return true;
  }

  private blocking(): string[] {
    if (!this.unsafe()) return [];
    const named = this.d.blockers?.() ?? [];
    return named.length > 0 ? named : ["running work"];
  }

  /** How long the update waited past its deadline and for what, to end the restart's notification; "" if it did not. */
  private waitNote(): string {
    if (!this.waited) return "";
    const minutes = Math.floor((this.now() - this.waited.since) / 60_000);
    return ` It waited ${minutes} min for ${[...this.waited.work].join(", ")}.`;
  }

  private due(): boolean {
    if (this.drainSince !== null) return true;
    // A due change whose window closed (or that cannot wait) holds even before the next tick starts its drain.
    if (!this.pending && this.moved === null && this.release === null) return false;
    return this.urgent !== null || this.now() >= (this.batchSince ?? this.now()) + this.batchMs();
  }

  /**
   * Whether a due update has waited for the whole drain deadline without `maybeUpdate` completing; reports it once.
   * At least a minute, so no drain time is short enough to give up between two ticks.
   */
  private stalled(): boolean {
    if (this.offline()) {
      this.unreachedSince = null;
      return false;
    }
    this.unreachedSince ??= this.now();
    const waited = this.now() - this.unreachedSince;
    if (waited < Math.max(this.drainMs(), 60_000)) return false;
    if (!this.released) {
      this.released = true;
      const due = this.urgent ?? (this.merges > 0 ? `${this.merges} change(s) wait` : "it was draining");
      this.d.notify(
        "heart.problem",
        "boros's update is stuck",
        // The tick's step comes first: bodies are cut at 300 characters (FIX-240).
        `For ${Math.floor(waited / 60_000)} min no scheduling tick got through the self-update step.${this.tickLine()}${this.releaseLine()} An update is due (${due}); new cards start again meanwhile, the heart's log has the tick's error.`,
      );
    }
    return true;
  }

  /** The tick's step for the stuck-update alert, with a leading space; "" when unknown. */
  private tickLine(): string {
    const note = this.tickNote().trim();
    return note ? ` ${note}` : "";
  }

  /** A release step running too long, with a leading space; "" when none. */
  private releaseLine(): string {
    const note = this.releaseNote().trim();
    return note ? ` ${note}` : "";
  }

  /** Whether this heart runs from the release checkout. */
  onRelease(): boolean {
    return this.d.releaseDir !== undefined && resolve(this.d.releaseDir) === resolve(this.d.repoDir);
  }

  /** The changes waiting for the batch window to close, or null when none waits or the drain started. */
  batch(): Batch | null {
    if (this.batchSince === null || this.drainSince !== null || this.updating || this.restarting) return null;
    return { since: this.batchSince, applyAt: this.batchSince + this.batchMs(), merges: this.merges };
  }

  /** Why the waiting changes apply without their window, or null. */
  urgency(): string | null {
    return this.urgent;
  }

  /**
   * The drain of an update that replaces the supervisor and waits for running work, or null when none waits (or the
   * update is under way).
   */
  drain(): Drain | null {
    // Asked on every tick, offline ones included: forget the wait there too (see `stalled`).
    if (this.offline()) this.unreachedSince = null;
    if (this.drainSince === null || !this.plan?.replaces || this.updating || this.restarting) return null;
    if (this.released || this.yielding()) return null;
    return { since: this.drainSince, deadline: this.drainSince + this.drainMs() };
  }

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  private drainMs(): number {
    return this.d.drainMs?.() ?? 10 * 60_000;
  }

  private headWaitMs(): number {
    return this.d.headWaitMs?.() ?? 5 * 60_000;
  }

  /** Let Head turns start again, if they were held. */
  private releaseHeads(): void {
    if (this.headsSince === null) return;
    this.headsSince = null;
    this.d.holdHeads?.(false);
  }

  /** Whether new Head turns are held for an update that ends Head sessions (boros#1717). */
  holdingHeads(): boolean {
    return this.headsSince !== null;
  }

  private batchMs(): number {
    return this.d.batchMs?.() ?? 0;
  }

  /**
   * update_heart (HEART-157): look for the newest release (or, on main, the newest commit) now, fetching its tags at
   * once, and apply it without waiting for the batch window, on the same path as a self-update: it still waits for
   * work a restart cannot checkpoint, and a release that does not install or load is refused and leaves the heart on
   * the version it runs. Says which: restarting onto a version, already current, waiting for work, or failed and why.
   */
  async updateNow(): Promise<HeartUpdateResult> {
    if (this.restarting || this.relaunching)
      return { outcome: "waiting", release: this.restartingTo, why: "a restart is already under way" };
    this.asked = true;
    // A fresh look now, whatever the clock says: the look's interval, the tags' fetch and a retry's wait are skipped.
    this.lastCheck = Number.NEGATIVE_INFINITY;
    this.lastFetch = Number.NEGATIVE_INFINITY;
    this.releaseAfter = 0;
    this.migrateAfter = 0;
    this.lastWhy = null;
    // A heart that follows main (no release, no agent to move) looks at origin's main as after a merge: the periodic
    // look only notices a checkout something else moved.
    if (!this.onRelease() && !(this.d.releaseDir && this.d.service)) {
      this.pending = true;
      this.recheck = true;
      if (this.batchSince === null) this.batchSince = this.now();
    }
    try {
      const outcome = await this.maybeUpdate();
      const running = this.bootTag ?? this.bootCommit?.slice(0, 7) ?? null;
      switch (outcome) {
        case "restarting":
          return { outcome, release: this.restartingTo, why: null };
        case "failed":
          return { outcome, release: running, why: this.lastWhy ?? "the update failed" };
        case "waiting":
          return { outcome, release: running, why: this.waitingWhy() };
        case "batched":
          return { outcome: "waiting", release: running, why: "the update is collecting changes" };
        default:
          // "idle" while another update is under way, else nothing newer than what runs.
          return this.updating
            ? { outcome: "waiting", release: running, why: "an update is already under way" }
            : {
                outcome: "current",
                release: running,
                why: `the heart already runs the newest version (${running ?? "unknown"})`,
              };
      }
    } finally {
      this.asked = false;
    }
  }

  /** What a waiting update waits for, in words. */
  private waitingWhy(): string {
    const work = this.blocking();
    return work.length > 0
      ? `it waits for work a restart cannot checkpoint: ${work.join(", ")}; it applies once that ends`
      : "it waits for agent turns under way to end; it applies once they do";
  }

  /**
   * restart_heart (HEART-157): restart the heart on the code it runs, through its service controller. Nothing new
   * starts in this process any more; the sessions run on in the supervisor and the next heart reattaches them.
   */
  restartNow(): void {
    this.restarting = true;
    this.d.restart();
  }

  /** Whether a restart was asked for: this process only waits for it. */
  isRestarting(): boolean {
    return this.restarting || this.relaunching;
  }

  /**
   * Called on every tick. After a merge into boros it pulls the new commit; and every `checkEveryMs` it also
   * notices when the checkout moved on its default branch by any other means (a merge with `gh`, a `git pull`),
   * so the running heart never stays behind its own code. Updates only once nothing would be interrupted.
   */
  async maybeUpdate(): Promise<UpdateOutcome> {
    // Ticks overlap (the loop's tick and one an event started): steps run one after the other, each with a fresh
    // look, so a due update never restarts the heart twice (seen on 4-core CI runners, FIX-164).
    const run = this.queue.then(() => this.step());
    this.queue = run.catch(() => undefined);
    const outcome = await run;
    this.unreachedSince = null;
    this.released = false;
    return outcome;
  }

  private async step(): Promise<UpdateOutcome> {
    // A restart was asked for: this process only waits for it.
    if (this.updating || this.relaunching || this.restarting) return "idle";
    const git = new Git(this.d.repoDir);
    if (this.bootCommit === null) {
      this.bootCommit = await git.head();
      if (this.onRelease()) this.bootTag = await headTag(git);
      await this.restoreUrgency(git);
    }
    // Looked up as soon as possible after the merge: later commits of main need not be urgent.
    if (this.pending) await this.stored.target(() => this.mergedTip(git));
    if (!this.pending && this.moved === null && this.release === null) {
      const now = this.now();
      if (now - this.lastCheck < (this.d.checkEveryMs ?? 60_000)) return "idle";
      this.lastCheck = now;
      if (!(await this.look(git))) return "idle";
      this.collect();
      this.recheck = true;
      // Only merges along main are batched: a release tag is already a batch, and a patch release (a critical fix,
      // a rescue) must apply at the next safe point (ADR 0042).
      if (this.release !== null && !this.urgent) this.urgent = `it is the release ${this.release}`;
    }
    // Asked for now (update_heart): what is due skips the batch window.
    if (this.asked && !this.urgent) this.urgent = "an operator asked for it";
    if (this.drainSince === null) {
      // The batch window: cards keep starting while changes collect, unless one of them cannot wait.
      if (this.recheck) {
        this.recheck = false;
        if (!this.urgent) {
          this.urgent = await this.urgentChange(git);
          // A release is found again by the look after a restart.
          if (this.urgent && this.release === null) this.stored.mark(this.urgent);
        }
      }
      if (!this.urgent && this.now() < (this.batchSince ?? this.now()) + this.batchMs()) return "batched";
      // From here no new work starts (holding; backfill only while a supervisor update drains).
      this.drainSince = this.now();
    }
    // Work a restart cannot checkpoint holds every update; meanwhile agents' turns go on. Running cards hold only an
    // update that replaces the supervisor (ADR 0058), and only while a turn is under way before the drain deadline:
    // no new turn starts meanwhile (HEART-118). A heart-only update restarts at once.
    const { replaces } = await this.decide(git);
    const deadline = this.drainSince + this.drainMs();
    const busy = this.d.busy();
    if (busy && this.unsafe()) {
      // Head turns are held only right before the restart: never for the whole wait on unsafe work.
      this.releaseHeads();
      // Past its limit the gate stays closed: reviews wait at it, and so are checkpointed instead of held for ever.
      this.d.parkTurns?.(this.pastLimit() ? PARK_MARGIN_MS : null);
      // Records what it waits for past the deadline, even if nothing else asks whether the heart holds.
      this.yielding();
      return "waiting";
    }
    if (replaces && busy) this.d.parkTurns?.(Math.max(0, deadline - this.now()) + PARK_MARGIN_MS);
    if (busy && replaces && this.now() < deadline && this.turning()) return "waiting";
    // The restart ends every Head session (boros#1717): no new Head turn starts, and one under way gets
    // updateHeadTurnMinutes to end; a turn still running then is taken up again after the restart.
    if (replaces) {
      if (this.headsSince === null) {
        this.headsSince = this.now();
        this.d.holdHeads?.(true);
      }
      if (this.now() < this.headsSince + this.headWaitMs() && (this.d.headTurning?.() ?? false))
        return "waiting";
    }
    // Applying holds again; work that turns unsafe meanwhile gets a window of its own (see `settle`).
    if (this.waited) this.heldAgain = this.now();
    this.gaveWayTo = null;
    this.updating = true;
    const moved = this.moved;
    const release = this.release;
    this.pending = false;
    this.moved = null;
    this.release = null;
    this.batchSince = null;
    this.merges = 0;
    this.urgent = null;
    try {
      if (release !== null)
        return this.onRelease() ? await this.toRelease(git, release) : await this.migrate(git, release);
      if (moved === null) return await this.update(git);
      // Something may have moved it again while work drained.
      const to = await this.movedOnMain(git);
      return to ? await this.restartOnto(git, to, to) : "current";
    } finally {
      this.updating = false;
      // No restart after all (a failed or empty update): the agents start turns again, and so do the Heads.
      if (!this.restarting) {
        this.d.parkTurns?.(null);
        this.releaseHeads();
      }
      // An update that turned out to replace the supervisor waits again, as a drain (see restartOnto).
      if (!this.pending && this.moved === null && this.release === null) {
        this.plan = null;
        this.waited = null;
      }
      this.drainSince = null;
      this.heldAgain = null;
      this.gaveWayTo = null;
    }
  }

  /**
   * What was urgent before this heart booted: cleared when the code it runs contains it, else it still cannot wait. A
   * version that was refused is not tried again; the next merge then applies at once.
   */
  private async restoreUrgency(git: Git): Promise<void> {
    const urgency = this.stored.read();
    if (!urgency) return;
    // A release checkout follows tags, never the merges into main (ADR 0042).
    if (this.onRelease()) return this.stored.clear();
    const target = await this.stored.target(() => this.mergedTip(git));
    if (target && this.bootCommit) {
      if ((await git.tryRun("merge-base", "--is-ancestor", target, this.bootCommit)).ok)
        return this.stored.clear();
      if (this.d.kvGet("update.blocked") === target) return;
    }
    if (!this.pending) this.collect();
    this.pending = true;
    this.recheck = true;
    this.urgent ??= urgency.reason;
  }

  /**
   * A commit that surely contains every merge made so far: origin's default branch, freshly fetched (without an
   * origin, the checkout's head). Null when the fetch fails: a stale ref may not contain them.
   */
  private async mergedTip(git: Git): Promise<string | null> {
    if (!(await git.tryRun("remote", "get-url", "origin")).ok) return git.head();
    const main = await git.defaultBranch();
    if (!(await git.tryRun("fetch", "origin", main)).ok) return null;
    const tip = await git.tryRun("rev-parse", `origin/${main}`);
    return tip.ok ? tip.out : null;
  }

  /**
   * The periodic look for something to update to. From the release checkout: a newer release tag, never main. From
   * another checkout: the newest release tag, to move to the release checkout; with none yet, main as before.
   */
  private async look(git: Git): Promise<boolean> {
    if (this.onRelease()) {
      if (this.now() < this.releaseAfter) return false;
      this.release = await this.newerRelease(git);
      return this.release !== null;
    }
    if (this.d.releaseDir && this.d.service && this.now() >= this.migrateAfter) {
      this.release = await this.firstRelease(git);
      if (this.release !== null) return true;
    }
    this.moved = await this.movedOnMain(git);
    if (!this.moved) await this.warnIfStuck(git);
    return this.moved !== null;
  }

  /** Fetches origin's tags at most every `fetchEveryMs`. */
  private async fetchTagsSometimes(git: Git): Promise<void> {
    if (this.now() - this.lastFetch < (this.d.fetchEveryMs ?? 600_000)) return;
    this.lastFetch = this.now();
    await fetchTags(git);
  }

  /**
   * The newest release tag that is newer than the one this heart booted on and was never refused. Only releases newer
   * than the newest refused or rolled-back one count: after a rollback to the stable release (HEART-110), the dailies
   * between it and the failing one are not taken again. A tag on the commit the heart runs (a promotion to stable) is
   * the same code: no update.
   */
  private async newerRelease(git: Git): Promise<string | null> {
    await this.fetchTagsSometimes(git);
    const blocked = blockedReleases(this.d.home);
    const hold = newestRelease(blocked, []);
    const tags = (await localTags(git)).filter((t) => !hold || isNewer(t, hold));
    const newest = newestRelease(tags, blocked);
    if (!newest || !isNewer(newest, this.bootTag)) return null;
    const commit = await git.tryRun("rev-parse", `${newest}^{commit}`);
    if (commit.ok && commit.out.split("\n")[0]?.trim() === this.bootCommit) {
      this.bootTag = newest;
      return null;
    }
    return newest;
  }

  /** The release a heart on main moves to; with none yet, it says once that it keeps running from main. */
  private async firstRelease(git: Git): Promise<string | null> {
    await this.fetchTagsSometimes(git);
    const newest = newestRelease(await localTags(git), blockedReleases(this.d.home));
    if (newest) return newest;
    if (this.d.kvGet("update.noRelease") !== "1") {
      this.d.kvSet("update.noRelease", "1");
      this.d.notify(
        "heart.problem",
        "boros runs from main",
        `No vX.Y.Z release of boros exists yet, so the heart keeps running from ${this.d.repoDir} and follows main. It moves to ${this.d.releaseDir} by itself with the first release.`,
      );
    }
    return null;
  }

  /**
   * From the release checkout: install and prove the newer tag in the staging checkout first (HEART-159), so a release
   * that does not install or load never touches the checkout the heart runs from; then check it out here, build the
   * UI and restart onto it (or go back to the old one when that fails).
   */
  private async toRelease(git: Git, tag: string): Promise<"current" | "waiting" | "restarting" | "failed"> {
    const before = await git.head();
    const commit = await git.tryRun("rev-parse", `${tag}^{commit}`);
    if (!commit.ok) return this.fail(`release ${tag} is not in ${this.d.repoDir}: ${commit.out}`);
    const to = firstLine(commit.out);
    if (to === this.bootCommit) return "current";
    const release = { channel: "release", fromTag: this.bootTag, toTag: tag } as const;
    if (this.proven !== to) {
      const proof = await this.proveRelease(tag);
      if (proof === "busy") return "current";
      if (!proof.ok) {
        const from = this.bootCommit ?? before;
        const failed = { from, to, fromName: this.bootTag ?? from.slice(0, 7), toName: tag, release };
        return proof.again
          ? this.retryRelease(proof.why, failed)
          : this.refused({ ...failed, why: proof.why, output: proof.output });
      }
      this.proven = to;
    }
    const checkout = await git.tryRun("checkout", "-q", "--detach", "--force", tag);
    if (!checkout.ok) return this.fail(`git checkout ${tag} failed in ${this.d.repoDir}: ${checkout.out}`);
    return this.restartOnto(git, to, before, release);
  }

  /**
   * Install release `tag` in the staging checkout and prove it loads there, never in the running checkout. `again`: it
   * failed for a reason that is not the release's (the staging checkout could not be prepared). "busy": another
   * process prepares a release checkout right now.
   */
  private async proveRelease(
    tag: string,
  ): Promise<{ ok: true } | { ok: false; why: string; output: string; again: boolean } | "busy"> {
    const dir = join(this.d.home, RELEASE_STAGING_DIR);
    const prepared = await withReleaseLock(this.d.home, () =>
      prepareRelease({ source: this.d.repoDir, dir, tag }),
    );
    if (prepared === null) return "busy";
    if (!prepared.ok)
      return {
        ok: false,
        why: `it cannot prepare ${dir} at ${tag}: ${prepared.why}`,
        output: "",
        again: true,
      };
    const r = await (this.d.install ?? pnpmInstall)(dir);
    if (!r.ok)
      return {
        ok: false,
        why: `pnpm install failed for ${tag}: ${r.output.slice(-200)}`,
        output: r.output,
        again: false,
      };
    const s = await (this.d.smoke ?? smokeTest)(dir);
    if (!s.ok)
      return {
        ok: false,
        why: `the new heart does not load: ${s.output.slice(-200)}`,
        output: s.output,
        again: false,
      };
    return { ok: true };
  }

  /** A newer release could not be tried for a reason that may pass: say why, and look again in an hour. */
  private retryRelease(why: string, o: { fromName: string; toName: string }): "failed" {
    this.releaseAfter = this.now() + RETRY_MS;
    return this.fail(`${why}. boros keeps running ${o.fromName} and tries ${o.toName} again in an hour.`);
  }

  /**
   * From main: prepare the release checkout at `tag` (clone, install, prove it loads, build the UI), point the heart's
   * agent at it and restart there. Any failure leaves the heart on main and says why; a release that fails to install,
   * load or build RELEASE_TRIES times is never tried again.
   */
  private async migrate(git: Git, tag: string): Promise<"current" | "restarting" | "failed"> {
    const dir = this.d.releaseDir;
    const service = this.d.service;
    if (!dir || !service) return "current";
    logMove(this.d.home, `preparing ${dir} at ${tag}, while the heart keeps running`);
    const prepared = await withReleaseLock(this.d.home, () =>
      prepareRelease({ source: this.d.repoDir, dir, tag }),
    );
    // Another process (`boros install`) prepares it right now: look again later.
    if (prepared === null) return "current";
    if (!prepared.ok) return this.retryMigration(`it cannot prepare ${dir} at ${tag}: ${prepared.why}`);
    const refuse = (why: string) => {
      const tries = this.triedRelease(tag);
      if (tries < RELEASE_TRIES) return this.retryMigration(`${why} (try ${tries} of ${RELEASE_TRIES})`);
      blockRelease(this.d.home, tag);
      return this.fail(`${why}. boros keeps running from main; ${tag} is not retried.`);
    };
    const r = await (this.d.install ?? pnpmInstall)(dir);
    if (!r.ok) return refuse(`pnpm install failed for ${tag}: ${r.output.slice(-200)}`);
    const s = await (this.d.smoke ?? smokeTest)(dir);
    if (!s.ok) return refuse(`${tag} does not load: ${s.output.slice(-200)}`);
    const b = await (this.d.build ?? uiBuilder(this.d.home))(dir);
    if (!b.ok) return refuse(`the UI of ${tag} does not build: ${b.output.slice(-200)}`);

    const replaces = this.plan?.replaces ?? true;
    const why = this.plan?.why ?? "boros cannot attach them to the new heart";
    logMove(this.d.home, `${dir} is ready at ${tag}`);
    await this.settle(replaces);
    this.backUpState();
    const from = this.bootCommit ?? (await git.head());
    const switched = switchService(service, { from: this.d.repoDir, to: dir, home: this.d.home });
    if (!switched.ok) return this.retryMigration(`it cannot point its agent at ${dir}: ${switched.why}`);
    const record: DeployRecord = {
      from,
      to: prepared.commit,
      at: new Date().toISOString(),
      attempts: 0,
      channel: "migration",
      fromTag: null,
      toTag: tag,
      service: { ...service, backup: switched.backup },
    };
    writeFileSync(join(this.d.home, DEPLOY_FILE), JSON.stringify(record, null, 2));
    logMove(this.d.home, `plist switched: ${service.plist} starts the heart from ${dir}`);
    const sessions = replaces
      ? `Running agent sessions are restarted: ${why}.`
      : "Running agent sessions keep running.";
    this.d.notify(
      "card.handoff",
      "boros moves to its releases",
      `Restarting on ${tag} from ${dir}. ${sessions}${this.waitNote()}`,
    );
    this.clearBlocked();
    this.restarting = true;
    this.relaunching = true;
    this.restartingTo = tag;
    this.relaunch(service);
    return "restarting";
  }

  /**
   * Relaunches the agent from its rewritten plist and leaves the stopping to it: exiting first would let KeepAlive
   * start the old definition again. If the relaunch has not stopped this heart in time, it exits by itself.
   */
  private relaunch(service: LaunchdService): void {
    const relaunch =
      this.d.relaunch ?? ((s: LaunchdService) => relaunchDetached(s, { log: moveLogPath(this.d.home) }));
    relaunch(service);
    const grace = this.d.relaunchGraceMs ?? RELAUNCH_GRACE_MS;
    if (grace <= 0) this.d.restart();
    else setTimeout(() => this.d.restart(), grace).unref();
  }

  /** A move to the release checkout failed for a reason that may pass: say why, and try again in an hour. */
  private retryMigration(why: string): "failed" {
    this.migrateAfter = this.now() + RETRY_MS;
    return this.fail(`${why}. It keeps running from main and tries again in an hour.`);
  }

  /** Where the due update goes (a release tag's commit, a moved checkout or main's tip) and whether it replaces the supervisor, decided once per update. */
  private async decide(git: Git): Promise<{ to: string; replaces: boolean }> {
    if (this.plan) return this.plan;
    if (this.release !== null) {
      const tag = await git.tryRun("rev-parse", `${this.release}^{commit}`);
      if (!this.onRelease() && this.moveCheck) {
        const why = await this.moveCheck(this.release).catch(
          (e: unknown) =>
            `boros could not check the session supervisor: ${e instanceof Error ? e.message : String(e)}`,
        );
        this.plan = {
          to: tag.ok ? tag.out : this.release,
          replaces: why !== null,
          ...(why !== null ? { why } : {}),
        };
        return this.plan;
      }
      // A tag it cannot read here: the update drains, the safe way.
      this.plan = tag.ok
        ? { to: tag.out, replaces: await this.replaces(this.bootCommit ?? tag.out, tag.out) }
        : { to: this.release, replaces: true };
      return this.plan;
    }
    const to = this.moved ?? (await this.target(git));
    this.plan = { to, replaces: await this.replaces(this.bootCommit ?? to, to) };
    return this.plan;
  }

  /** The commit a merge into boros brings: the tip of origin's default branch, or the checkout's head without one. */
  private async target(git: Git): Promise<string> {
    const main = await git.defaultBranch();
    if (!(await git.tryRun("remote", "get-url", "origin")).ok) return git.head();
    await git.tryRun("fetch", "origin", main);
    const tip = await git.tryRun("rev-parse", `origin/${main}`);
    return tip.ok ? tip.out : git.head();
  }

  private async replaces(from: string, to: string): Promise<boolean> {
    if (!this.d.replacesSupervisor) return true;
    if (from === to) return false;
    // When it cannot tell, the update drains: the safe way.
    return this.d.replacesSupervisor(from, to).catch(() => true);
  }

  private unsafe(): boolean {
    return (this.d.unsafe ?? this.d.busy)();
  }

  private turning(): boolean {
    return this.d.turning?.() ?? true;
  }

  /**
   * A change to the update or recovery code cannot wait for the window: it may fix how boros updates or recovers.
   * Looks at what the checkout would move to (origin's default branch, else the checkout itself) since the boot.
   */
  private async urgentChange(git: Git): Promise<string | null> {
    if (!this.bootCommit) return null;
    let target = "HEAD";
    // A release moves to its tag, not to main.
    if (this.release !== null) target = this.release;
    else if ((await git.tryRun("remote", "get-url", "origin")).ok) {
      const main = await git.defaultBranch();
      if ((await git.tryRun("fetch", "origin", main)).ok) target = `origin/${main}`;
    }
    const diff = await git.tryRun("diff", "--name-only", this.bootCommit, target);
    if (!diff.ok) return null;
    const file = diff.out.split("\n").find((f) => URGENT_PATHS.some((urgent) => urgent(f)));
    return file ? `it changes ${file}` : null;
  }

  /**
   * Right before the restart: wait for work a restart cannot checkpoint (a merge that started meanwhile), then keep
   * the work of every card still running.
   */
  private async settle(replaces: boolean): Promise<void> {
    if (this.d.busy()) {
      while (this.unsafe()) await new Promise((r) => setTimeout(r, this.d.settleEveryMs ?? 1_000));
      // A heart-only update keeps every session running in the supervisor: nothing to checkpoint.
      if (replaces && this.d.busy()) await this.d.checkpoint?.();
    }
    if (replaces) await this.d.stopSupervisor?.();
  }

  /** The checkout's commit when it moved away from the boot commit, on the default branch and clean. */
  private async movedOnMain(git: Git): Promise<string | null> {
    const main = await git.defaultBranch();
    if ((await git.run("branch", "--show-current")).trim() !== main) return null;
    if (!(await git.isClean())) return null;
    const head = await git.head();
    if (head === this.bootCommit || this.d.kvGet("update.blocked") === head) return null;
    return head;
  }

  /**
   * The checkout is off its default branch or has local changes, so the heart cannot follow main. Tell the user
   * once per commit of main it cannot reach (never on every tick), so it never stays behind unnoticed.
   */
  private async warnIfStuck(git: Git): Promise<void> {
    const main = await git.defaultBranch();
    const branch = (await git.run("branch", "--show-current")).trim();
    const clean = await git.isClean();
    if (branch === main && clean) return;
    let target = main;
    if ((await git.tryRun("remote", "get-url", "origin")).ok) {
      if (Date.now() - this.lastFetch >= (this.d.fetchEveryMs ?? 600_000)) {
        this.lastFetch = Date.now();
        await git.tryRun("fetch", "origin", main);
      }
      target = `origin/${main}`;
    }
    const sha = await git.tryRun("rev-parse", target);
    if (!sha.ok || sha.out === this.bootCommit || this.d.kvGet("update.warned") === sha.out) return;
    this.d.kvSet("update.warned", sha.out);
    const why =
      branch === main ? "has local changes" : `is on branch ${branch || "a detached HEAD"}, not ${main}`;
    this.d.notify(
      "heart.problem",
      "boros cannot update itself",
      `Its checkout ${this.d.repoDir} ${why}, so boros cannot update itself: it runs ${this.bootCommit?.slice(0, 7)} while ${main} is at ${sha.out.slice(0, 7)}. Put the checkout back on a clean ${main} and work in a git worktree.`.slice(
        0,
        300,
      ),
    );
  }

  /**
   * A new version did not install, load or build. A release is tried again an hour later up to RELEASE_TRIES times,
   * then blocked; a commit of main is blocked at once. A blocked version is recorded (`update.blocked`), shown as the
   * update's state until a newer version runs, and handed to the culprit (HEART-96).
   */
  private refused(o: {
    from: string;
    to: string;
    fromName: string;
    toName: string;
    release?: { toTag: string };
    why: string;
    output: string;
  }): "failed" {
    if (o.release) {
      const tries = this.triedRelease(o.release.toTag);
      if (tries < RELEASE_TRIES) {
        this.releaseAfter = this.now() + RETRY_MS;
        return this.fail(
          `${o.why}. boros keeps running ${o.fromName} and tries ${o.toName} again in an hour (try ${tries} of ${RELEASE_TRIES}).`,
        );
      }
      blockRelease(this.d.home, o.release.toTag);
    }
    recordBlocked(this.d.kvSet, {
      commit: o.to,
      name: o.toName,
      running: o.fromName,
      why: o.why,
      at: new Date(this.now()),
    });
    this.lastWhy = `${o.why}. boros keeps running ${o.fromName}; ${o.toName} is not retried.`;
    const taken =
      this.refusals?.({ from: o.from, to: o.to, name: o.toName, step: o.why, log: o.output }) ?? false;
    if (taken) return "failed";
    return this.fail(
      `${o.why}. boros keeps running ${o.fromName}; ${o.toName} is not retried. Start a rescue to fix it.`,
    );
  }

  /**
   * The version boros refused to run (kv `update.blocked`) while the heart still runs an older one, or null when none
   * is: shown as the update's state in `boros status` and `/api/health` (HEART-159).
   */
  blockedUpdate(): BlockedUpdate | null {
    const commit = this.d.kvGet("update.blocked");
    if (!commit) return null;
    const raw = this.d.kvGet(BLOCKED_FACTS_KEY);
    let facts: BlockedFacts | null = null;
    try {
      const parsed = BlockedFacts.safeParse(raw ? JSON.parse(raw) : null);
      facts = parsed.success ? parsed.data : null;
    } catch {
      // Stored by an older heart, or damaged: the commit alone still says what is blocked.
      facts = null;
    }
    return {
      commit,
      name: facts?.name ?? commit.slice(0, 7),
      running: facts?.running ?? null,
      why: facts?.why ?? null,
      since: facts?.since ?? null,
    };
  }

  /**
   * How far a heart on the release checkout lags behind the newest release tag (blocked or not), and since when it
   * has been seen behind that tag; null when it runs the newest, or does not run from the release checkout. Reads the
   * local tags only: the updater fetches them. The first sighting is kept in kv, so a restart does not reset it.
   */
  async releaseLag(): Promise<ReleaseLag | null> {
    if (!this.onRelease()) return null;
    const git = new Git(this.d.repoDir);
    if (this.bootCommit === null) {
      this.bootCommit = await git.head();
      this.bootTag = await headTag(git);
    }
    const newest = newestRelease(await localTags(git), []);
    if (!newest || !isNewer(newest, this.bootTag)) {
      if (this.d.kvGet(RELEASE_LAG_KEY)) this.d.kvSet(RELEASE_LAG_KEY, "");
      return null;
    }
    let stored: z.infer<typeof StoredLag> | null = null;
    try {
      const raw = this.d.kvGet(RELEASE_LAG_KEY);
      const parsed = StoredLag.safeParse(raw ? JSON.parse(raw) : null);
      stored = parsed.success ? parsed.data : null;
    } catch {
      // A damaged record only loses when the lag was first seen: it starts again now.
      stored = null;
    }
    if (stored?.newest !== newest) {
      stored = { newest, since: this.now() };
      this.d.kvSet(RELEASE_LAG_KEY, JSON.stringify(stored));
    }
    return { running: this.bootTag, newest, since: stored.since };
  }

  /** A newer version is about to run: whatever was blocked before is behind it now. */
  private clearBlocked(): void {
    if (this.d.kvGet("update.blocked")) this.d.kvSet("update.blocked", "");
    if (this.d.kvGet(BLOCKED_FACTS_KEY)) this.d.kvSet(BLOCKED_FACTS_KEY, "");
  }

  /** Counts one more failed try of release `tag` and returns how many there were. */
  private triedRelease(tag: string): number {
    const key = `update.releaseTries.${tag}`;
    const tries = Number(this.d.kvGet(key) ?? "0") + 1;
    this.d.kvSet(key, String(tries));
    return tries;
  }

  /**
   * Backs up the state database right before the restart onto new code, whose migrations may change it (ADR 0041).
   * A failed backup is reported but does not stop the update: boros must keep updating itself, and the watchdog's
   * daily backups remain.
   */
  private backUpState(): void {
    try {
      backupBeforeUpdate({ home: this.d.home, now: new Date(this.now()) });
    } catch (e) {
      this.d.notify(
        "heart.problem",
        "boros updates without a fresh backup",
        keepEnding(
          `${e instanceof Error ? e.message : String(e)}. The update goes on; the daily backups remain.`,
          300,
        ),
      );
    }
  }

  private fail(why: string): "failed" {
    this.lastWhy = why;
    this.d.notify("heart.problem", "boros did not update itself", keepEnding(why, 300));
    return "failed";
  }

  private async update(git: Git): Promise<"current" | "waiting" | "restarting" | "failed"> {
    const main = await git.defaultBranch();
    const branch = (await git.run("branch", "--show-current")).trim();
    if (branch !== main)
      return this.fail(`its checkout ${this.d.repoDir} is on ${branch || "a detached HEAD"}, not ${main}`);
    if (!(await git.isClean())) return this.fail(`its checkout ${this.d.repoDir} has local changes`);

    const before = await git.head();
    const blocked = this.d.kvGet("update.blocked");
    if ((await git.tryRun("remote", "get-url", "origin")).ok) {
      const fetched = await git.tryRun("fetch", "origin", main);
      if (!fetched.ok) return this.fail(`git fetch failed: ${fetched.out}`);
      const target = await git.run("rev-parse", `origin/${main}`);
      // A version that was rolled back is not tried again: the checkout stays until a newer commit.
      if (target !== before && target !== blocked) {
        const ff = await git.tryRun("merge", "--ff-only", target);
        if (!ff.ok) return this.fail(`its checkout cannot fast-forward to ${target.slice(0, 7)}: ${ff.out}`);
      }
    }
    const to = await git.head();
    if (to === this.bootCommit || to === blocked) return "current";
    return this.restartOnto(git, to, before);
  }

  /**
   * Prove `to` loads and restart onto it. `before` is where the checkout was before this update moved it: on a
   * failure the checkout goes back there. When something else moved it (before === to), it is left alone.
   */
  private async restartOnto(
    git: Git,
    to: string,
    before: string,
    release?: { channel: "release"; fromTag: string | null; toTag: string },
  ): Promise<"waiting" | "restarting" | "failed"> {
    const from = this.bootCommit ?? before;
    const fromName = release?.fromTag ?? from.slice(0, 7);
    const toName = release?.toTag ?? to.slice(0, 7);
    const replaces = this.plan?.to === to ? this.plan.replaces : await this.replaces(from, to);
    if (replaces && !this.plan?.replaces && this.d.busy()) {
      // Decided as a heart-only update, but the commit it reached replaces the supervisor: drain first. The checkout
      // already moved there, so the next ticks take it as a moved checkout (or the same release again).
      if (release) this.release = release.toTag;
      else this.moved = to;
      this.plan = { to, replaces };
      // Its batch window already closed: the drain starts on the next tick.
      this.batchSince = this.now();
      this.urgent = "it replaces the session supervisor";
      return "waiting";
    }
    const changed = await git.run("diff", "--name-only", from, to);
    const depsChanged = changed.split("\n").some(isDependencyChange);
    const install = this.d.install ?? pnpmInstall;
    const smoke = this.d.smoke ?? smokeTest;
    const refuse = async (why: string, output: string) => {
      if (before !== to) {
        await git.run("reset", "--hard", before);
        if (depsChanged) await install(this.d.repoDir);
      }
      return this.refused({ from, to, fromName, toName, ...(release ? { release } : {}), why, output });
    };
    if (depsChanged) {
      const r = await install(this.d.repoDir);
      if (!r.ok) return refuse(`pnpm install failed for ${toName}: ${r.output.slice(-200)}`, r.output);
    }
    // A release was proven in the staging checkout already (see toRelease).
    if (this.proven !== to) {
      const s = await smoke(this.d.repoDir);
      if (!s.ok) return refuse(`the new heart does not load: ${s.output.slice(-200)}`, s.output);
    }
    // The heart serves the UI from its build: without this the browser keeps the old screens.
    const b = await (this.d.build ?? uiBuilder(this.d.home))(this.d.repoDir);
    if (!b.ok) return refuse(`the UI does not build: ${b.output.slice(-200)}`, b.output);

    await this.settle(replaces);
    this.backUpState();
    const record: DeployRecord = { from, to, at: new Date().toISOString(), attempts: 0, ...(release ?? {}) };
    writeFileSync(join(this.d.home, DEPLOY_FILE), JSON.stringify(record, null, 2));
    this.d.notify("card.handoff", "boros is updating itself", `Restarting on ${toName}.${this.waitNote()}`);
    this.clearBlocked();
    this.restarting = true;
    this.restartingTo = toName;
    this.d.restart();
    return "restarting";
  }
}

/** The folder of the data folder that holds the state database's backups (ADR 0041, shared with the watchdog). */
export const BACKUPS_DIR = "backups";
/** How many pre-update backups are kept. */
export const PRE_UPDATE_BACKUPS_KEPT = 3;
/** The watchdog's naming (apps/watchdog/src/backup.ts): `state.pre-update.<ISO time with - for : and .>.db`. */
const PRE_UPDATE_NAME = /^state\.pre-update\.\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.db$/;

/**
 * Writes a consistent copy of `<home>/state.db` to `<home>/backups/state.pre-update.<time>.db` with `VACUUM INTO`
 * (one read transaction, while the heart keeps writing), under a temporary name renamed when complete, then keeps
 * only the newest PRE_UPDATE_BACKUPS_KEPT pre-update backups; the watchdog's daily ones are left alone. Returns the
 * backup's path, or null when there is no database yet. Throws with the files and SQLite's error when it fails.
 */
export function backupBeforeUpdate(o: { home: string; now: Date }): string | null {
  const dbFile = join(o.home, "state.db");
  if (!existsSync(dbFile)) return null;
  const dir = join(o.home, BACKUPS_DIR);
  mkdirSync(dir, { recursive: true });
  const name = `state.pre-update.${o.now.toISOString().replace(/[:.]/g, "-")}.db`;
  const file = join(dir, name);
  const partial = `${file}.partial`;
  rmSync(partial, { force: true });
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbFile, { readOnly: true, timeout: 30_000 });
    db.prepare("VACUUM INTO ?").run(partial);
    db.close();
    db = null;
    renameSync(partial, file);
  } catch (e) {
    try {
      db?.close();
    } finally {
      rmSync(partial, { force: true });
    }
    throw new Error(`cannot back up ${dbFile} to ${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const old = readdirSync(dir)
    .filter((n) => PRE_UPDATE_NAME.test(n))
    .sort()
    .reverse()
    .slice(PRE_UPDATE_BACKUPS_KEPT);
  for (const n of old) rmSync(join(dir, n), { force: true });
  return file;
}

/** How a step of an update (install, smoke test, UI build) ended; on a failure, `output` ends with how it ended. */
export interface StepResult {
  ok: boolean;
  output: string;
}

/** The parts of a finished child process that say how it ended. */
export interface Ended {
  exitCode?: number | undefined;
  signal?: string | undefined;
  timedOut?: boolean;
  all?: string | undefined;
  shortMessage?: string | undefined;
}

/**
 * A finished step as a StepResult. A failed one says how it ended (exit code, signal, timeout): a process killed or
 * timed out before it printed anything otherwise leaves an empty reason.
 */
export function stepResult(r: Ended, timeoutMs?: number): StepResult {
  const output = (r.all ?? "").trimEnd();
  if (r.exitCode === 0 && !r.timedOut && !r.signal) return { ok: true, output };
  const how = r.timedOut
    ? `timed out after ${Math.round((timeoutMs ?? 0) / 1000)} s`
    : r.signal
      ? `killed by ${r.signal}`
      : r.exitCode !== undefined
        ? `exit code ${r.exitCode}`
        : `it did not start: ${r.shortMessage ?? "no reason given"}`;
  return { ok: false, output: output ? `${output} (${how})` : `(${how})` };
}

export async function pnpmInstall(repoDir: string): Promise<StepResult> {
  const r = await execa("pnpm", [...PNPM_INSTALL_ARGS], { cwd: repoDir, reject: false, all: true });
  return stepResult(r);
}

/**
 * Builds the UI into a folder outside the checkout, then swaps it in: a failed build never leaves the heart without
 * screens, and the checkout stays clean (an untracked folder would stop later updates).
 */
/**
 * `text` cut to at most `max` characters by dropping its middle, never its end: a note's conclusion (what boros does
 * next) comes last, and long paths in the middle must not push it out.
 */
export function keepEnding(text: string, max: number): string {
  if (text.length <= max) return text;
  const tail = Math.floor((max - 1) / 2);
  return `${text.slice(0, max - 1 - tail)}…${text.slice(text.length - tail)}`;
}

export function uiBuilder(home: string): (repoDir: string) => Promise<StepResult> {
  return async (repoDir: string) => {
    const next = join(home, "ui-next");
    const timeout = 300_000;
    const r = await execa(
      "pnpm",
      ["--filter", "@boros/ui", "exec", "vite", "build", "--outDir", next, "--emptyOutDir"],
      { cwd: repoDir, reject: false, all: true, timeout },
    );
    const built = stepResult(r, timeout);
    if (!built.ok) return built;
    const dist = join(repoDir, "apps/ui/dist");
    const previous = join(home, "ui-previous");
    rmSync(previous, { recursive: true, force: true });
    if (existsSync(dist)) renameSync(dist, previous);
    renameSync(next, dist);
    return { ok: true, output: r.all ?? "" };
  };
}

/** Loads every heart module and the settings in a separate process, without starting anything. */
export async function smokeTest(repoDir: string): Promise<StepResult> {
  const timeout = 120_000;
  const r = await execa("pnpm", ["--filter", "@boros/heart", "exec", "tsx", "src/update/smoke.ts"], {
    cwd: repoDir,
    reject: false,
    all: true,
    timeout,
  });
  return stepResult(r, timeout);
}

/** After an update the new heart reports it is healthy, or how it went. */
export function deployRecord(home: string): DeployRecord | null {
  const file = join(home, DEPLOY_FILE);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as DeployRecord;
  } catch {
    return null;
  }
}

/** The first line of a git output (Git.tryRun appends stderr). */
function firstLine(out: string): string {
  return out.split("\n")[0]?.trim() ?? "";
}

export function clearDeploy(home: string): void {
  rmSync(join(home, DEPLOY_FILE), { force: true });
}
