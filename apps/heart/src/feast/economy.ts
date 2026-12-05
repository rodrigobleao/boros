import type { Card, EventName, FeastState, RuntimeId, UsageSnapshot } from "@boros/shared";
import type { Db } from "../db/database";
import { effectiveRisk } from "../scheduler/risk";
import type { SettingsStore } from "../settings/store";
import { actualShares, nextProject, type ProjectFeastState } from "./allocate";
import { type AlwaysFeastingPlan, planAlwaysFeasting } from "./always";
import { type UsageTracker, windowLabel } from "./usage";

export type EatState = "eating" | "paused" | "idle";

/**
 * The token economy: when to eat and when to stop, Always Feasting, and which project gets the next agent slot.
 * Pure policy over the usage the runtimes report; it never starts or stops an agent itself — the heart does.
 * It works on any runtime that reports a session window (vendor-neutral `UsageSnapshot`).
 */
export class Economy {
  private feastingActive = false;
  /** Always Feasting start time and when it was computed (recomputed every `recomputeMinutes`). */
  private feastingStart: { at: number; startAt: Date } | null = null;

  constructor(
    private readonly d: {
      db: Db;
      settings: SettingsStore;
      usage: UsageTracker;
      notify: (event: EventName, title: string, body: string, url?: string) => void;
      now: () => Date;
    },
  ) {}

  /** The runtime whose quota Feast plans around: the first one playing the fang role. */
  runtime(): RuntimeId {
    return this.d.settings.get().roles.fang[0]?.runtime ?? "claude";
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

  setEat(project: string, state: EatState, reason: string | null): void {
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

  /** Stop at the threshold and resume after the reset (decision 28); then the Always Feasting plan (decision 29). */
  assess(projects: string[], runningAgents: number): AlwaysFeastingPlan {
    const s = this.d.settings.get();
    const u = this.snapshot();
    // Readings come only from running agents: once the window's reset has passed, the last one says nothing about
    // the new window. Without this an eat paused at 100% would wait forever, since nothing runs to report again.
    const reset =
      u.session.resetsAt !== null && new Date(u.session.resetsAt).getTime() <= this.d.now().getTime();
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
        (reset || (used !== null && used < s.feast.stopAtUsage * 100))
      ) {
        this.setEat(p, "eating", null);
        this.d.notify("eat.resumed", `Eat resumed for ${p}`, `The ${label} window reset`, "/feast");
      }
    }

    const af = s.alwaysFeasting;
    const lastActivity = this.d.db.kvGet("activity.last");
    const nowMs = this.d.now().getTime();
    const fresh =
      this.feastingStart && nowMs - this.feastingStart.at < af.recomputeMinutes * 60_000
        ? this.feastingStart.startAt
        : undefined;
    const plan = planAlwaysFeasting({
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

  /** May this project take agent slots now (eating, or Always Feasting is on)? */
  hungry(project: string): boolean {
    return this.eatState(project).state === "eating" || this.feastingActive;
  }

  /** Which cards a project may start: everything while eating; only eligible risks under Always Feasting. */
  eligible(project: string): (c: Card) => boolean {
    const risks = this.d.settings.get().alwaysFeasting.eligibleRisks;
    return (c) => this.eatState(project).state === "eating" || risks.includes(effectiveRisk(c, project));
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
      this.d.notify("eat.finished", `Eat finished for ${p}`, "No more ready cards", `/p/${p}/board`);
    }
  }

  view(
    states: ProjectFeastState[],
    running: (project: string) => string[],
    agents: { running: number; allowed: number; limitedBy: string | null },
    plan: { startAt: Date | null; reason: string },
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
      alwaysFeasting: {
        enabled: s.alwaysFeasting.enabled,
        todayWeAreFeasting: this.todayWeAreFeasting(),
        nextStartAt: plan.startAt?.toISOString() ?? null,
        reason: plan.reason,
      },
    };
  }
}
