import type { Card, EventName, FeastState, FeastUpdate, RuntimeId, UsageSnapshot } from "@boros/shared";
import type { Db } from "../db/database";
import { isLongTerm } from "../scheduler/promotion";
import { effectiveRisk } from "../scheduler/risk";
import type { SettingsStore } from "../settings/store";
import { actualShares, nextProject, type ProjectFeastState } from "./allocate";
import { type QuotaWindow, type UsageTracker, windowLabel } from "./usage";

export type EatState = "eating" | "paused" | "idle";

/**
 * When a project's Ready cards are free again, if every one is held only by a hold with a known expiry (boros#1424):
 * the earliest expiry, or null when there is no Ready card or one of them is held without a known expiry (null).
 */
export function heldOnlyUntil(expiries: ReadonlyArray<string | null>): string | null {
  if (expiries.length === 0 || expiries.some((e) => e === null)) return null;
  return [...(expiries as string[])].sort()[0] ?? null;
}

/** A window this full refuses work: eats pause here, never earlier (the whole window is used, boros#1202). */
const FULL = 100;

const SELF_CONSUMPTION_OFF = "self-consumption is off: cards start only through eat and bite";

/** Whether self-consumption dispatches this tick, and why not when it does not. */
export interface SelfConsumptionPlan {
  shouldRun: boolean;
  /** Always null: self-consumption has no planned start (the tick still records the field). */
  startAt: Date | null;
  reason: string;
}

/** Why an eat-locked project's eat stays off (FIX-232): what to lift, and where. */
export function eatLockedReason(project: string): string {
  return `${project} is eat-locked in settings: no one turns its eat on until the lock is lifted (remove ${project} from feast.eatLocked)`;
}

/**
 * The token economy: when to eat and when to stop, self-consumption, and which project gets the next agent slot.
 * Pure policy over the usage the runtimes report; it never starts or stops an agent itself — the heart does.
 * It works on any runtime that reports a session window (vendor-neutral `UsageSnapshot`).
 */
export class Economy {
  /** Whether self-consumption dispatched at the last tick; null before the first. */
  private dispatching: boolean | null = null;
  /** Eats paused for quota: when each may next try one card, in case the provider reset the window early. */
  private probeDue = new Map<string, number>();
  /** Eats paused for quota that may dispatch one card in this tick. */
  private probes = new Set<string>();

  constructor(
    private readonly d: {
      db: Db;
      settings: SettingsStore;
      usage: UsageTracker;
      notify: (event: EventName, title: string, body: string, url?: string) => void;
      /** An eat ended: the heart sends `eat.finished` with its run summary. Without it, the economy sends it. */
      finished?: (project: string) => void;
      now: () => Date;
    },
  ) {}

  /** The runtime whose quota Feast plans around: the first AI of the fang row's default chain (ADR 0056). */
  runtime(): RuntimeId {
    const s = this.d.settings.get();
    const fangs = s.routing.matrix.fang.default.flatMap((id) => s.ais.filter((e) => e.id === id));
    return (fangs.find((e) => s.runtimes[e.runtime].enabled) ?? fangs[0])?.runtime ?? "claude";
  }

  snapshot(): UsageSnapshot {
    return this.d.usage.get(this.runtime());
  }

  windowPct(): number | null {
    return this.snapshot().session.usedPct;
  }

  // ---------- eat state ----------

  eatState(project: string): { state: EatState; reason: string | null } {
    const row = this.d.db.get<{ state: EatState; reason: string | null }>(
      "SELECT state, reason FROM eats WHERE project = ?",
      project,
    );
    return row ?? { state: "idle", reason: null };
  }

  /** Is the project eat-locked in settings (`feast.eatLocked`)? Then no actor turns its eat on (FIX-232). */
  locked(project: string): boolean {
    return this.d.settings.get().feast.eatLocked.includes(project);
  }

  /**
   * Set a project's eat. An eat-locked project's eat is never turned on (FIX-232): asked to, it stays as it is, so a
   * caller resuming several projects (a kill switch's release) goes on with the others. Callers that answer someone
   * check {@link locked} first and refuse with {@link eatLockedReason}.
   */
  setEat(project: string, state: EatState, reason: string | null): void {
    if (state === "eating" && this.locked(project)) return;
    this.d.db.run(
      "INSERT INTO eats (project, state, reason, started_at) VALUES (?, ?, ?, ?) ON CONFLICT(project) DO UPDATE SET state = excluded.state, reason = excluded.reason",
      project,
      state,
      reason,
      this.d.now().toISOString(),
    );
  }

  /** Cost each project spent in the current session window (the unit of the Feast shares). */
  windowCost(project: string): number {
    const u = this.snapshot().session;
    const since =
      u.resetsAt && u.minutes
        ? new Date(new Date(u.resetsAt).getTime() - u.minutes * 60_000).toISOString()
        : new Date(0).toISOString();
    return (
      this.d.db.get<{ c: number }>(
        "SELECT COALESCE(SUM(cost_usd), 0) AS c FROM runs WHERE project = ? AND started_at >= ?",
        project,
        since,
      )?.c ?? 0
    );
  }

  // ---------- the decisions of one tick ----------

  /** Is self-consumption on (`selfConsumption.mode`)? */
  selfConsuming(): boolean {
    return this.d.settings.get().selfConsumption.mode === "on";
  }

  /**
   * Pause eats on a full window and resume them after its reset (decision 28, using the whole window, boros#1202);
   * then whether self-consumption dispatches. `busy` tells which projects run a card: an eat paused for quota tries
   * one card every `quotaRetryMinutes` only while none of its cards runs (a running card paused for quota already
   * tries again by itself).
   */
  assess(
    projects: string[],
    _runningAgents = 0,
    busy: (project: string) => boolean = () => false,
  ): SelfConsumptionPlan {
    const s = this.d.settings.get();
    const u = this.snapshot();
    // Readings come only from running agents: once the window's reset has passed, or the reading is older than the
    // window, the last one says nothing about the new window (the tracker reads it as unknown). Without this an eat
    // paused at 100% would wait forever, since nothing runs to report again.
    const reset =
      (u.session.resetsAt !== null && new Date(u.session.resetsAt).getTime() <= this.d.now().getTime()) ||
      (u.session.unknownSince ?? null) !== null;
    const used = reset ? null : u.session.usedPct;
    const label = windowLabel(u.session.minutes);

    for (const p of projects) {
      const e = this.eatState(p);
      if (e.state === "eating" && used !== null && used >= FULL) {
        this.setEat(p, "paused", "usage");
        this.d.notify(
          "eat.paused",
          `Eat paused for ${p}`,
          `${Math.round(used)}% of the ${label} window used; resumes after ${u.session.resetsAt ?? "reset"}`,
          "/feast",
        );
      } else if (
        e.state === "paused" &&
        e.reason === "usage" &&
        s.feast.autoResume &&
        !this.locked(p) &&
        (reset || (used !== null && used < FULL))
      ) {
        this.setEat(p, "eating", null);
        this.d.notify("eat.resumed", `Eat resumed for ${p}`, `The ${label} window reset`, "/feast");
      }
    }
    this.planProbes(projects, used, busy);

    // Self-consumption keeps no reserve of either window: known, unknown, stale or high usage never holds it back.
    const dispatching = this.selfConsuming();
    const plan: SelfConsumptionPlan = {
      shouldRun: dispatching,
      startAt: null,
      reason: dispatching ? "dispatching" : SELF_CONSUMPTION_OFF,
    };
    if (dispatching !== this.dispatching) {
      // The first tick only learns the state: a restart is not a start or a stop.
      if (this.dispatching !== null)
        this.d.notify(
          dispatching ? "feasting.started" : "feasting.finished",
          dispatching ? "Self-consumption started" : "Self-consumption stopped",
          dispatching
            ? `Starting ${s.selfConsumption.eligibleRisks.join(", ") || "no"}-risk cards by itself`
            : SELF_CONSUMPTION_OFF,
          "/feast",
        );
      this.dispatching = dispatching;
    }
    return plan;
  }

  /**
   * An eat paused for quota tries one card every `quotaRetryMinutes`: a provider may reset a window early, and only a
   * running agent reads the new window (principle 5). It tries only while the provider refuses work or its usage is
   * unknown: below 100% the window has room, and the eat resumes by itself at the next tick.
   */
  private planProbes(projects: string[], used: number | null, busy: (project: string) => boolean): void {
    const s = this.d.settings.get().feast;
    const now = this.d.now().getTime();
    const every = s.quotaRetryMinutes * 60_000;
    for (const p of projects) {
      const e = this.eatState(p);
      if (e.state !== "paused" || e.reason !== "usage" || !s.autoResume || this.locked(p)) {
        this.probeDue.delete(p);
        continue;
      }
      const due = this.probeDue.get(p);
      if (due === undefined) {
        this.probeDue.set(p, now + every);
        continue;
      }
      if (now < due || busy(p) || (used !== null && used < 100)) continue;
      this.probes.add(p);
      this.probeDue.set(p, now + every);
    }
  }

  /** The heart started a card for an eat paused for quota: its try for this interval is spent. */
  probed(project: string): void {
    this.probes.delete(project);
  }

  /** At the end of a tick: a try that found nothing to start waits for the next interval. */
  endProbes(): void {
    this.probes.clear();
  }

  /**
   * End a project's eat pause for quota (the user said so, or the provider showed the quota is back). An eat paused
   * by the user (bask) stays paused. Returns whether it resumed.
   */
  resume(project: string, why: string): boolean {
    const e = this.eatState(project);
    if (e.state !== "paused" || e.reason !== "usage" || this.locked(project)) return false;
    this.setEat(project, "eating", null);
    this.probeDue.delete(project);
    this.d.notify("eat.resumed", `Eat resumed for ${project}`, why, "/feast");
    return true;
  }

  /**
   * A window of `runtime` has room again: every eat paused for quota resumes when it is the runtime Feast plans
   * around and the session window (the one eats pause on), unless the user turned automatic resume off.
   */
  resumeAll(projects: string[], runtime: RuntimeId, window: QuotaWindow, why: string): string[] {
    if (runtime !== this.runtime() || window !== "session" || !this.d.settings.get().feast.autoResume)
      return [];
    return projects.filter((p) => this.resume(p, why));
  }

  /**
   * May this project take agent slots now (eating, self-consumption is on, or a paused eat tries one card)? Never an
   * eat-locked project's (FIX-232): an eat left on when the lock was set ends at the tick's finish. Self-consumption
   * reads no usage: whether the windows are known, unknown, stale or high, it keeps no reserve of them.
   */
  hungry(project: string): boolean {
    if (this.locked(project)) return false;
    const eat = this.eatState(project);
    if (eat.state === "eating" || this.probes.has(project)) return true;
    // A project the user basked starts nothing by itself: only a bite or an eat starts its cards (boros#1203).
    return this.selfConsuming() && !this.basked(eat);
  }

  /**
   * Does a start in this project come from self-consumption alone: it may take slots, yet it neither eats nor tries a
   * card for a paused eat? Those starts are the ones a runtime refused for quota holds back (boros#1203).
   */
  selfConsumed(project: string): boolean {
    if (this.locked(project) || this.probes.has(project) || !this.selfConsuming()) return false;
    const eat = this.eatState(project);
    return eat.state !== "eating" && !this.basked(eat);
  }

  /** An eat the user paused (bask): neither paused for quota nor running. */
  private basked(eat: { state: EatState; reason: string | null }): boolean {
    return eat.state === "paused" && eat.reason !== "usage";
  }

  /**
   * Has the window Feast plans around room for an eat paused for quota, as `assess` reads it: its reset passed (or its
   * reading expired), or it is not full.
   */
  quotaRoom(): boolean {
    const u = this.snapshot().session;
    const reset =
      (u.resetsAt !== null && new Date(u.resetsAt).getTime() <= this.d.now().getTime()) ||
      (u.unknownSince ?? null) !== null;
    return reset || (u.usedPct !== null && u.usedPct < FULL);
  }

  /**
   * Which cards a project may start: everything while eating; only eligible risks under self-consumption. Whether
   * self-consumption is on is {@link hungry}'s to say: this filter is also read for cards a bite or a reservation
   * weighs, with the mode off. Never a long-term backlog card, under an eat or self-consumption (ADR 0106).
   */
  eligible(project: string): (c: Card) => boolean {
    const risks = this.d.settings.get().selfConsumption.eligibleRisks;
    return (c) =>
      !this.locked(project) &&
      !isLongTerm(c) &&
      (this.eatState(project).state === "eating" ||
        this.probes.has(project) ||
        risks.includes(effectiveRisk(c, project, this.d.settings.get())));
  }

  states(projects: string[], hasStartable: (project: string) => boolean): ProjectFeastState[] {
    const shares = this.d.settings.get().feast.shares;
    return projects.map((p) => {
      const eating = this.hungry(p);
      return {
        project: p,
        share: shares[p] ?? 0,
        cost: this.windowCost(p),
        eating,
        hasStartable: eating && hasStartable(p),
      };
    });
  }

  /** The eating project furthest below its share (weighted fair share). */
  next(states: ProjectFeastState[]): string | null {
    return nextProject(states);
  }

  /**
   * An eat ends when nothing runs and nothing more can start. One whose Ready cards are held only by holds with a known
   * expiry (`heldUntil`: a breaker's halfOpenAt, a quota wake-up; boros#1424) does not end: it waits, and its cards
   * start at the tick after the expiry.
   */
  finish(
    projects: string[],
    busy: (project: string) => boolean,
    states: ProjectFeastState[],
    heldUntil: (project: string) => string | null = () => null,
  ): void {
    for (const p of projects) {
      if (this.eatState(p).state !== "eating" || busy(p)) continue;
      if (states.find((x) => x.project === p)?.hasStartable) continue;
      if (heldUntil(p) !== null) continue;
      this.setEat(p, "idle", null);
      if (this.d.finished) this.d.finished(p);
      else this.d.notify("eat.finished", `Eat finished for ${p}`, "No more ready cards", `/p/${p}/board`);
    }
  }

  view(
    states: ProjectFeastState[],
    running: (project: string) => string[],
    agents: { running: number; allowed: number; limitedBy: string | null },
    /** The tick's self-consumption plan; the view reads the mode and the board itself. */
    _plan: { reason: string },
    update: FeastUpdate | null = null,
  ): FeastState {
    const actual = actualShares(states);
    const s = this.d.settings.get();
    return {
      projects: states.map((x) => ({
        project: x.project,
        share: x.share,
        actualShare: actual[x.project] ?? 0,
        costUsd: x.cost,
        running: running(x.project),
        state: this.eatState(x.project).state,
      })),
      agentsRunning: agents.running,
      agentsAllowed: agents.allowed,
      limitedBy: agents.limitedBy,
      update,
      selfConsumption: {
        mode: s.selfConsumption.mode,
        reason: this.idleReason(states, agents),
      },
    };
  }

  /**
   * Why self-consumption starts nothing now, or null while it does (a card runs or one can start): it is off, every
   * project is eat-locked, no agent slot is free, or no ready card has an eligible risk.
   */
  private idleReason(
    states: ProjectFeastState[],
    agents: { running: number; allowed: number; limitedBy: string | null },
  ): string | null {
    const s = this.d.settings.get().selfConsumption;
    if (s.mode === "off") return SELF_CONSUMPTION_OFF;
    const startable = states.some((x) => x.hasStartable);
    if (agents.running > 0 || (startable && agents.allowed > 0)) return null;
    if (states.length > 0 && states.every((x) => this.locked(x.project)))
      return "every project is eat-locked";
    if (startable) return `no agent slot free${agents.limitedBy ? `: ${agents.limitedBy}` : ""}`;
    return `no ready card of an eligible risk (${s.eligibleRisks.join(", ") || "none"})`;
  }
}
