import type { AttemptState, LadderStep } from "@boros/shared";
import type { Activity, Observation, ProcessInfo, ProcessTable, SupervisionSettings } from "./types";

const MINUTE = 60_000;

const WAITING: Record<"quota" | "network" | "user", AttemptState> = {
  quota: "waiting-quota",
  network: "waiting-network",
  user: "waiting-user",
};

interface Tool {
  pid: number;
  /** The process the tool started as; null when it was already gone at its start. */
  identity: ProcessInfo | null;
  cpuMs: number;
  outputBytes: number;
}

/** How an attempt is supervised. */
export interface MonitorOptions {
  /**
   * The attempt can be killed only through a process its agent reported (HEART-122): until it reports one, it is not
   * killable. Without this option every attempt counts as killable (the caller kills it its own way).
   */
  requireProcess?: boolean;
}

function isWait(a: Activity): a is { kind: "quota" | "network" | "user" } {
  return a.kind === "quota" || a.kind === "network" || a.kind === "user";
}

/**
 * The heartbeat of one agent attempt (HEART-107): it hears the attempt's events and activity, samples its tool's
 * process, and classifies the attempt into an AttemptState. Progress is an agent event, a change of activity, a tool
 * that used CPU or wrote output, or the end of a wait; waits for quota, the network or the user never count toward a
 * stall or the attempt cap.
 */
export class AttemptMonitor {
  private activity: Activity = { kind: "working" };
  private tool: Tool | null = null;
  private progressAt: number;
  /** The last ladder step taken: the stall clock restarts from it, so a nudge gets as long again. */
  private interventionAt: number;
  /** Where the cap's active time is counted from: the start, or the last wrap-up. */
  private capFrom: number;
  /** Time spent waiting since capFrom, finished waits only. */
  private waitedMs = 0;
  private waitStart: number | null = null;
  /** The agent's own process, once it reported one: it exiting mid-attempt loses the attempt. */
  private agent: { pid: number; identity: ProcessInfo | null } | null = null;

  constructor(
    private readonly clock: () => number,
    private readonly processes: ProcessTable,
    private readonly settings: () => SupervisionSettings,
    private readonly options: MonitorOptions = {},
  ) {
    const now = clock();
    this.progressAt = now;
    this.interventionAt = now;
    this.capFrom = now;
  }

  /** Any event from the attempt's agent. */
  event(): void {
    this.progressAt = this.clock();
  }

  /** The agent changed what it does: a tool's process is identified by its pid and start time now. */
  setActivity(activity: Activity): void {
    const now = this.clock();
    if (this.waitStart !== null && !isWait(activity)) {
      this.waitedMs += now - this.waitStart;
      this.waitStart = null;
    } else if (this.waitStart === null && isWait(activity)) {
      this.waitStart = now;
    }
    this.tool = null;
    if (activity.kind === "tool") {
      const identity = this.processes.read(activity.pid);
      this.tool = { pid: activity.pid, identity, cpuMs: identity?.cpuMs ?? 0, outputBytes: 0 };
    }
    this.activity = activity;
    this.progressAt = now;
  }

  /**
   * The agent's own process (HEART-122): the attempt is lost when it goes, and it is what kill-and-resume kills. Not
   * progress by itself: the event that reported it is.
   */
  setAgent(pid: number): void {
    this.agent = { pid, identity: this.processes.read(pid) };
  }

  /** The agent's process, when it reported one. */
  agentPid(): number | null {
    return this.agent?.pid ?? null;
  }

  /** The running tool's process, when a tool runs. */
  toolPid(): number | null {
    return this.tool?.pid ?? null;
  }

  /** Whether the agent's process reported is gone, or its pid now belongs to another process. */
  agentLost(): boolean {
    const a = this.agent;
    if (a === null) return false;
    const info = this.processes.read(a.pid);
    return a.identity === null || info === null || info.startedAt !== a.identity.startedAt;
  }

  /** The running tool's output so far, in bytes: growth is progress. */
  output(totalBytes: number): void {
    if (this.tool === null || totalBytes <= this.tool.outputBytes) return;
    this.tool.outputBytes = totalBytes;
    this.progressAt = this.clock();
  }

  /** A ladder step was taken on the attempt: its clocks restart accordingly. */
  intervened(step: LadderStep): void {
    const now = this.clock();
    this.interventionAt = now;
    if (step === "kill-and-resume" || step === "resume-with-wrap-up") {
      // The attempt's process is killed and its session resumed: whatever tool ran is gone.
      this.tool = null;
      this.activity = { kind: "working" };
      this.waitStart = null;
      // The killed agent's process is gone: the resumed one reports its own.
      if (step === "kill-and-resume") this.agent = null;
    }
    if (step === "resume-with-wrap-up") {
      this.capFrom = now;
      this.waitedMs = 0;
    }
  }

  /** Classify the attempt now. */
  sample(): Observation {
    const now = this.clock();
    const s = this.settings();
    const tool = this.tool !== null;
    const lost = this.sampleTool(now) || this.agentLost();
    const killable = !this.options.requireProcess || this.agent !== null || tool;
    const waitingNow = this.waitStart === null ? 0 : now - this.waitStart;
    const activeMs = now - this.capFrom - this.waitedMs - waitingNow;
    const overCap = s.attemptCapMinutes > 0 && activeMs >= s.attemptCapMinutes * MINUTE;
    const base = { lost, overCap, tool, killable, progressAt: this.progressAt, activeMs, at: now };
    if (lost) return { ...base, state: "stalled" };
    const a = this.activity;
    if (isWait(a)) return { ...base, state: WAITING[a.kind] };
    const quiet = now - Math.max(this.progressAt, this.interventionAt);
    const limit = a.kind === "tool" ? s.toolStallMinutes : s.stallMinutes;
    if (limit > 0 && quiet >= limit * MINUTE) return { ...base, state: "stalled" };
    const state: AttemptState =
      a.kind === "tool" ? "running-tool" : a.kind === "model" ? "waiting-model" : "working";
    return { ...base, state };
  }

  /** Read the tool's process: CPU it used is progress. True when the process is lost (gone or its pid reused). */
  private sampleTool(now: number): boolean {
    const tool = this.tool;
    if (tool === null) return false;
    const info = this.processes.read(tool.pid);
    if (tool.identity === null || info === null || info.startedAt !== tool.identity.startedAt) return true;
    if (info.cpuMs > tool.cpuMs) {
      tool.cpuMs = info.cpuMs;
      this.progressAt = now;
    }
    return false;
  }
}
