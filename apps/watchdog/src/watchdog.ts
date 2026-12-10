import type { HealthClient, HealthFacts } from "./health";
import { type CommandOutcome, forcedRestart, gracefulRestart, type Launchctl } from "./launchctl";
import {
  type Reading,
  type Rung,
  STEPS_KEPT,
  type Step,
  type StepKind,
  saveStatus,
  takeRestartRequest,
  type WatchdogStatus,
} from "./status";

/** A heart with no completed tick for this long is stuck. */
export const TICK_STALE_MS = 5 * 60_000;
/** How long a restart has to make the heart healthy before the next, stronger one. */
export const RUNG_WAIT_MS = 2 * 60_000;
/** After the forced restart failed too, how long before the ladder starts again from the graceful restart. */
export const GAVE_UP_RETRY_MS = 30 * 60_000;
/**
 * A heart that refuses connections (rather than not answering) may be restarting on its own, for an update or by
 * launchd: the ladder waits this long before it counts that as broken.
 */
export const UNREACHABLE_GRACE_MS = 60_000;
/** How often the heart's health is read. */
export const HEALTH_INTERVAL_MS = 30_000;
/** A heart start time that moved by more than this is a new process. */
const RESTART_SLACK_MS = 60_000;

export interface WatchdogDeps {
  now: () => Date;
  health: HealthClient;
  launchctl: Launchctl;
  /** The heart's launchd target (`gui/<uid>/dev.boros.heart`). */
  heartService: string;
  /** Never throws (notify.ts). */
  notify: (title: string, body: string) => Promise<void>;
  log: (line: string) => void;
  /** The volume the heart's boot step waits for, or null when it does not wait (HEART-73). */
  waitingFor: () => string | null;
  stateDir: string;
  status: WatchdogStatus;
}

type Assessment =
  | { state: "healthy"; detail: string }
  | { state: "waiting"; detail: string }
  | { state: "unhealthy"; detail: string; urgent: boolean };

const minutes = (ms: number) => Math.round(ms / 60_000);

/** Supervises the heart: reads its health, climbs the restart ladder and records every step. */
export class Watchdog {
  private nextCheck = 0;
  private unreachableSince: number | null = null;
  /** Set when the watchdog restarted the heart: the next new heart process is not a crash. */
  private restartOrdered = false;
  /** The last reading's state, so the log only says when it changes. */
  private previousState: Reading["state"] | null = null;

  constructor(private readonly d: WatchdogDeps) {}

  status(): WatchdogStatus {
    return this.d.status;
  }

  /** One poll: a restart asked by `boros watchdog restart`, then the health check when it is due. */
  async poll(): Promise<void> {
    if (takeRestartRequest(this.d.stateDir)) await this.requestedRestart();
    if (this.d.now().getTime() >= this.nextCheck) await this.check();
  }

  /** Reads the heart's health once and acts on it. */
  async check(): Promise<void> {
    const now = this.d.now();
    this.nextCheck = now.getTime() + HEALTH_INTERVAL_MS;
    const result = await this.d.health();
    const assessment = result.ok ? this.assess(result.facts, now) : this.failure(result.error, now);
    if (result.ok) {
      this.unreachableSince = null;
      await this.noticeRestart(result.facts, now);
    }
    this.d.status.lastReading = reading(now, assessment, result.ok ? result.facts : null);
    if (assessment.state !== this.previousState)
      this.d.log(`heart ${assessment.state}: ${assessment.detail}`);
    this.previousState = assessment.state;
    await this.climb(assessment, now);
    this.save();
  }

  private assess(facts: HealthFacts, now: Date): Assessment {
    const deadline = facts.update.drainDeadline ? Date.parse(facts.update.drainDeadline) : null;
    if (facts.update.state === "updating" && (deadline === null || now.getTime() < deadline + TICK_STALE_MS))
      return { state: "healthy", detail: `updating (version ${facts.version})` };
    const since = facts.lastTickAt
      ? now.getTime() - Date.parse(facts.lastTickAt)
      : facts.uptimeSeconds * 1000;
    if (since >= TICK_STALE_MS)
      return {
        state: "unhealthy",
        detail: facts.lastTickAt
          ? `no tick for ${minutes(since)} minutes`
          : `no tick since it started ${minutes(since)} minutes ago`,
        urgent: true,
      };
    return { state: "healthy", detail: `version ${facts.version}, up ${Math.round(facts.uptimeSeconds)} s` };
  }

  private failure(error: string, now: Date): Assessment {
    const volume = this.d.waitingFor();
    if (volume) {
      this.unreachableSince = null;
      return { state: "waiting", detail: `the heart waits for its volume ${volume}` };
    }
    // Not answering within the timeout is a hung heart; a refused connection may be a heart restarting by itself.
    const timedOut = /did not answer within/.test(error);
    this.unreachableSince ??= now.getTime();
    const urgent = timedOut || now.getTime() - this.unreachableSince >= UNREACHABLE_GRACE_MS;
    return { state: "unhealthy", detail: error, urgent };
  }

  /** A heart process the watchdog did not restart, whose last exit was an error, is a crash. */
  private async noticeRestart(facts: HealthFacts, now: Date): Promise<void> {
    const startedAt = now.getTime() - facts.uptimeSeconds * 1000;
    const previous = this.d.status.heartStartedAt ? Date.parse(this.d.status.heartStartedAt) : null;
    this.d.status.heartStartedAt = new Date(startedAt).toISOString();
    if (previous === null || startedAt - previous <= RESTART_SLACK_MS) return;
    if (this.restartOrdered) {
      this.restartOrdered = false;
      return;
    }
    const exit = lastExit(await this.d.launchctl(["print", this.d.heartService]));
    if (exit === null) {
      this.d.log("the heart restarted without the watchdog (clean exit or unknown)");
      return;
    }
    this.d.status.crashes += 1;
    this.record("crash", `the heart restarted after ${exit} (crash ${this.d.status.crashes})`);
  }

  private async climb(a: Assessment, now: Date): Promise<void> {
    const { ladder } = this.d.status;
    const waited = now.getTime() - Date.parse(ladder.since);
    if (a.state === "waiting") return;
    if (a.state === "healthy") {
      if (ladder.rung !== "idle") {
        const quiet = ladder.reason === "requested" && ladder.rung === "graceful";
        await this.step("healthy-again", `the heart is healthy again (${a.detail})`, !quiet);
        this.setRung("idle", now, "unhealthy");
      }
      return;
    }
    switch (ladder.rung) {
      case "idle":
        if (a.urgent) await this.restart("graceful", `the heart is unhealthy: ${a.detail}`, now, "unhealthy");
        return;
      case "graceful":
        if (waited >= RUNG_WAIT_MS)
          await this.restart(
            "forced",
            `still unhealthy ${minutes(waited)} minutes after a graceful restart: ${a.detail}`,
            now,
            ladder.reason,
          );
        return;
      case "forced":
        if (waited >= RUNG_WAIT_MS) {
          await this.step(
            "gave-up",
            `still unhealthy ${minutes(waited)} minutes after a forced restart: ${a.detail}. The watchdog tries again in ${minutes(GAVE_UP_RETRY_MS)} minutes`,
            true,
          );
          this.setRung("gave-up", now, ladder.reason);
        }
        return;
      case "gave-up":
        if (waited >= GAVE_UP_RETRY_MS)
          await this.restart("graceful", `still unhealthy: ${a.detail}`, now, "unhealthy");
        return;
    }
  }

  private async requestedRestart(): Promise<void> {
    const now = this.d.now();
    await this.step("restart-requested", "boros watchdog restart asked for a restart", false);
    await this.restart("graceful", "asked by boros watchdog restart", now, "requested");
    // Give the heart its time to come back before the next reading.
    this.nextCheck = now.getTime() + HEALTH_INTERVAL_MS;
    this.save();
  }

  private async restart(
    rung: "graceful" | "forced",
    why: string,
    now: Date,
    reason: "unhealthy" | "requested",
  ): Promise<void> {
    const outcome: CommandOutcome =
      rung === "graceful"
        ? await gracefulRestart(this.d.launchctl, this.d.heartService)
        : await forcedRestart(this.d.launchctl, this.d.heartService);
    this.restartOrdered = true;
    const command = rung === "graceful" ? "launchctl kickstart" : "launchctl kickstart -k";
    const result = outcome.ok ? "" : ` (${command} failed: ${outcome.detail})`;
    const notified = reason === "unhealthy" || rung === "forced";
    await this.step(
      rung === "graceful" ? "graceful-restart" : "forced-restart",
      `${rung} restart of the heart: ${why}${result}`,
      notified,
    );
    this.setRung(rung, now, reason);
  }

  private setRung(rung: Rung, now: Date, reason: "unhealthy" | "requested"): void {
    this.d.status.ladder = { rung, since: now.toISOString(), reason };
  }

  private record(kind: StepKind, detail: string): Step {
    const step: Step = { at: this.d.now().toISOString(), kind, detail };
    this.d.status.steps = [...this.d.status.steps, step].slice(-STEPS_KEPT);
    this.d.log(`${kind}: ${detail}`);
    return step;
  }

  /** Records a step in the status and the log, and tells the user when `notified`. */
  private async step(kind: StepKind, detail: string, notified: boolean): Promise<void> {
    this.record(kind, detail);
    this.save();
    if (!notified) return;
    try {
      await this.d.notify(TITLES[kind], detail);
    } catch (e) {
      // A failed notification never stops the ladder.
      this.d.log(`notifying failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private save(): void {
    try {
      saveStatus(this.d.stateDir, this.d.status);
    } catch (e) {
      this.d.log(`cannot write the status: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

const TITLES: Record<StepKind, string> = {
  "graceful-restart": "boros watchdog: restarting the heart",
  "forced-restart": "boros watchdog: forcing a heart restart",
  "gave-up": "boros watchdog: the heart does not recover",
  "healthy-again": "boros watchdog: the heart is healthy again",
  "restart-requested": "boros watchdog: restart requested",
  crash: "boros watchdog: the heart crashed",
};

function reading(now: Date, a: Assessment, facts: HealthFacts | null): Reading {
  return {
    at: now.toISOString(),
    state: a.state,
    detail: a.detail,
    version: facts?.version ?? null,
    uptimeSeconds: facts?.uptimeSeconds ?? null,
    lastTickAt: facts?.lastTickAt ?? null,
  };
}

/**
 * How the heart's previous process ended, from `launchctl print`, when it was an error: a non-zero exit code or a
 * terminating signal. Null for a clean exit or when launchctl cannot say.
 */
export function lastExit(print: CommandOutcome): string | null {
  if (!print.ok) return null;
  const signal = print.detail.match(/last terminating signal = ([^\n]+)/)?.[1]?.trim();
  if (signal) return `signal ${signal}`;
  const code = print.detail.match(/last exit code = (-?\d+)/)?.[1];
  if (code !== undefined && code !== "0") return `exit code ${code}`;
  return null;
}
