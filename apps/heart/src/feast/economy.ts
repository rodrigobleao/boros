import type { Card, EventName, FeastState, FeastUpdate, RuntimeId, UsageSnapshot } from "@boros/shared";
import type { Db } from "../db/database";
import { effectiveRisk } from "../scheduler/risk";
import type { SettingsStore } from "../settings/store";
import { actualShares, nextProject, type ProjectFeastState } from "./allocate";
import { type AlwaysFeastingPlan, planAlwaysFeasting } from "./always";
import { type QuotaWindow, type UsageTracker, windowLabel } from "./usage";

export type EatState = "eating" | "paused" | "idle";

/** Why an eat-locked project's eat stays off (FIX-232): what to lift, and where. */
export function eatLockedReason(project: string): string {
  return `${project} is eat-locked in settings: no one turns its eat on until the lock is lifted (remove ${project} from feast.eatLocked)`;
}

/** Turning on the eat of an eat-locked project (FIX-232). */
export class EatLockedError extends Error {
  constructor(readonly project: string) {
    super(eatLockedReason(project));
    this.name = "EatLockedError";
  }
}

/**
 * The token economy: when to eat and when to stop, Always Feasting, and which project gets the next agent slot.
 * Pure policy over the usage the runtimes report; it never starts or stops an agent itself — the heart does.
 * It works on any runtime that reports a session window (vendor-neutral `UsageSnapshot`).
 */
export class Economy {
  private feastingActive = false;
  /** Always Feasting start time and when it was computed (recomputed every `recomputeMinutes`). */
  private feastingStart: { at: number; startAt: Date } | null = null;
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

  /** Set a project's eat. Turning an eat-locked project's eat on throws {@link EatLockedError}: lift the lock first. */
  setEat(project: string, state: EatState, reason: string | null): void {
    if (state === "eating" && this.locked(project)) throw new EatLockedError(project);
    this.d.db.run(
      "INSERT INTO eats (project, state, reason, started_at) VALUES (?, ?, ?, ?) ON CONFLICT(project) DO UPDATE SET state = excluded.state, reason = excluded.reason",
      project,
      state,
      reason,
      this.d.now().toISOString(),
    );
  }

  todayWeAreFeasting(): boolean {
    return this.d.db.kvGet("feast.today") === this.d.now().toISOString().slice(0, 10);
  }

  setTodayWeAreFeasting(on: boolean): void {
    this.d.db.kvSet("feast.today", on ? this.d.now().toISOString().slice(0, 10) : "");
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

  /**
   * Stop at the threshold and resume after the reset (decision 28); then the Always Feasting plan (decision 29).
   * `busy` tells which projects run a card: an eat paused for quota tries one card every `quotaRetryMinutes` only
   * while none of its cards runs (a running card paused for quota already tries again by itself).
   */
  assess(
    projects: string[],
    runningAgents: number,
    busy: (project: string) => boolean = () => false,
  ): AlwaysFeastingPlan {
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
      if (e.state === "eating" && used !== null && used >= s.feast.stopAtUsage * 100) {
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
        (reset || (used !== null && used < s.feast.stopAtUsage * 100))
      ) {
        this.setEat(p, "eating", null);
        this.d.notify("eat.resumed", `Eat resumed for ${p}`, `The ${label} window reset`, "/feast");
      }
    }
    this.planProbes(projects, used, busy);

    const af = s.alwaysFeasting;
    const lastActivity = this.d.db.kvGet("activity.last");
    const nowMs = this.d.now().getTime();
    const fresh =
      this.feastingStart && nowMs - this.feastingStart.at < af.recomputeMinutes * 60_000
        ? this.feastingStart.startAt
        : undefined;
    // Always Feasting spends what is left of the week too: once the weekly reading expired it cannot know the
    // reserve is safe, so it does not run (the conservative default). A runtime that never reports a weekly window
    // is planned on its session window alone, as before.
    const weeklyExpired = u.weekly.unknownSince ?? null;
    const plan: AlwaysFeastingPlan =
      af.enabled && weeklyExpired !== null
        ? {
            shouldRun: false,
            startAt: null,
            expectedLeftoverPct: null,
            reason: `weekly usage unknown since ${weeklyExpired}: cannot keep the weekly reserve safely`,
          }
        : planAlwaysFeasting({
            now: this.d.now(),
            fixedStartAt: fresh,
            enabled: af.enabled,
            todayWeAreFeasting: this.todayWeAreFeasting(),
            lastUserActivity: lastActivity ? new Date(lastActivity) : null,
            windowUsedPct: used,
            windowResetsAt: u.session.resetsAt ? new Date(u.session.resetsAt) : null,
            weeklyUsedPct: u.weekly.usedPct,
            burnSamples: this.d.usage.burnSamples(),
            expectedAgents: Math.max(1, s.scheduler.maxAgents - runningAgents),
            safetyMarginMinutes: af.safetyMarginMinutes,
            idleMinutes: af.idleMinutes,
            minSamples: af.minSamples,
            coldStartHours: af.coldStartHours,
            weeklyReserve: af.weeklyReserve,
            stopAtUsage: s.feast.stopAtUsage,
          });
    if (!fresh) this.feastingStart = plan.startAt ? { at: nowMs, startAt: plan.startAt } : null;
    if (plan.shouldRun !== this.feastingActive) {
      this.feastingActive = plan.shouldRun;
      this.d.notify(
        plan.shouldRun ? "feasting.started" : "feasting.finished",
        plan.shouldRun ? "Always Feasting started" : "Always Feasting stopped",
        plan.reason,
        "/feast",
      );
    }
    return plan;
  }

  /**
   * An eat paused for quota tries one card every `quotaRetryMinutes`: a provider may reset a window early, and only a
   * running agent reads the new window (principle 5). It tries only while the provider refuses work or its usage is
   * unknown: below 100% the pause is the user's own stop threshold, and a card would spend the reserve they kept.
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
   * May this project take agent slots now (eating, Always Feasting is on, or a paused eat tries one card)? Never an
   * eat-locked project's (FIX-232): an eat left on when the lock was set ends at the tick's finish.
   */
  hungry(project: string): boolean {
    if (this.locked(project)) return false;
    return this.eatState(project).state === "eating" || this.feastingActive || this.probes.has(project);
  }

  /**
   * Has the window Feast plans around room for an eat paused for quota, as `assess` reads it: its reset passed (or its
   * reading expired), or its use is below the stop threshold.
   */
  quotaRoom(): boolean {
    const u = this.snapshot().session;
    const reset =
      (u.resetsAt !== null && new Date(u.resetsAt).getTime() <= this.d.now().getTime()) ||
      (u.unknownSince ?? null) !== null;
    return reset || (u.usedPct !== null && u.usedPct < this.d.settings.get().feast.stopAtUsage * 100);
  }

  /** Which cards a project may start: everything while eating; only eligible risks under Always Feasting. */
  eligible(project: string): (c: Card) => boolean {
    const risks = this.d.settings.get().alwaysFeasting.eligibleRisks;
    return (c) =>
      !this.locked(project) &&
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

  /** An eat ends when nothing runs and nothing more can start. */
  finish(projects: string[], busy: (project: string) => boolean, states: ProjectFeastState[]): void {
    for (const p of projects) {
      if (this.eatState(p).state !== "eating" || busy(p)) continue;
      if (states.find((x) => x.project === p)?.hasStartable) continue;
      this.setEat(p, "idle", null);
      if (this.d.finished) this.d.finished(p);
      else this.d.notify("eat.finished", `Eat finished for ${p}`, "No more ready cards", `/p/${p}/board`);
    }
  }

  view(
    states: ProjectFeastState[],
    running: (project: string) => string[],
    agents: { running: number; allowed: number; limitedBy: string | null },
    plan: { startAt: Date | null; reason: string },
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
      alwaysFeasting: {
        enabled: s.alwaysFeasting.enabled,
        todayWeAreFeasting: this.todayWeAreFeasting(),
        nextStartAt: plan.startAt?.toISOString() ?? null,
        reason: plan.reason,
      },
    };
  }
}
