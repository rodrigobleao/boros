import type { Detector, Signal } from "@boros/shared";
import type { TickDetectorDeps, TickInput } from "./input";

/**
 * The 'nothing running' anomaly check (FIX-189) as a detector: when it acts, its outcome raises the project's signal
 * (info when it started a card itself, critical when it filed a bug); when every Ready card waits for a stated reason,
 * nothing is raised. Quiet once the anomaly no longer holds.
 */
export function idleDetector(d: Pick<TickDetectorDeps, "checkIdle" | "idleHolds">): Detector<TickInput> {
  return {
    name: "idle",
    detect: (input) => {
      const signals: Signal<TickInput>[] = [];
      for (const outcome of d.checkIdle(input)) {
        if (outcome.outcome === "explained") continue;
        const { project } = outcome;
        const started = outcome.outcome === "started";
        signals.push({
          detector: "idle",
          key: project,
          project,
          card: started ? outcome.card : null,
          severity: started ? "info" : "critical",
          summary: started
            ? `${project} had Ready cards and nothing running: the anomaly check started ${outcome.card}`
            : `${project} has Ready cards and nothing running, and none can start (${outcome.cards.join(", ")})`,
          evidence: {
            events: [],
            facts: started
              ? { outcome: "started", card: outcome.card }
              : { outcome: "bug", cards: outcome.cards.join(",") },
          },
          quiet: () => !d.idleHolds(project),
        });
      }
      return signals;
    },
  };
}

/** The name of the idle-with-work detector (boros#1424). */
export const IDLE_WITH_WORK = "idle-with-work";

/** A project idle with Ready work now, with the causes of the holds over its Ready cards (scheduler/waits.ts). */
export interface IdleWithWork {
  project: string;
  causes: readonly string[];
}

/** The one alert of an idle stretch (scheduler/waits.ts IdleAlert). */
export interface IdleAlert {
  project: string;
  since: string;
  minutes: number;
  holds: Array<{ cause: string; minutes: number }>;
}

/** A day's idle minutes by hold cause (scheduler/waits.ts IdleMinutes). */
export interface IdleMinutes {
  day: string;
  byCause: Record<string, number>;
}

/**
 * The idle stretches the detector keeps (scheduler/waits.ts IdleLedger): detectors import no scheduler code, so the
 * heart hands it in.
 */
export interface IdleStretches {
  observe(idle: readonly IdleWithWork[], now: Date, alertMinutes: number): IdleAlert[];
  minutes(project: string): IdleMinutes | null;
}

/** What the idle-with-work detector reads and does, from the heart. */
export interface IdleWithWorkDeps {
  /** The projects idle with Ready work now: free slots, quota available, Ready cards, with the hold causes. */
  idle: (input: TickInput) => IdleWithWork[];
  /** The idle stretches and the day's minutes by cause. */
  ledger: IdleStretches;
  /** scheduler.idleAlertMinutes. */
  alertMinutes: () => number;
  /** One stretch reached idleAlertMinutes: the heart notes it for the head and adds one digest item. */
  alert: (alert: IdleAlert) => void;
  /** The day's idle minutes by cause of each project observed idle: the digest and inspect_scheduler show them. */
  minutes?: (project: string, minutes: IdleMinutes) => void;
}

/**
 * The idle-with-work detector (boros#1424): free slots, quota available and Ready cards, yet no card started for
 * scheduler.idleAlertMinutes. Each stretch alerts once, with each hold and how long it held; minutes accrue by hold
 * cause. It acts through its deps and raises no signal: the alert is its own, never an incident's.
 */
export function idleWithWorkDetector(d: IdleWithWorkDeps): Detector<TickInput> {
  return {
    name: IDLE_WITH_WORK,
    detect: (input) => {
      const idle = d.idle(input);
      for (const alert of d.ledger.observe(idle, input.now, d.alertMinutes())) d.alert(alert);
      for (const { project } of idle) {
        const minutes = d.ledger.minutes(project);
        if (minutes) d.minutes?.(project, minutes);
      }
      return [];
    },
  };
}
