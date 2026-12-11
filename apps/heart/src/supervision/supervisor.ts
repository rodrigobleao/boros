import { AttemptMonitor } from "./attempt";
import type { StepJournal } from "./journal";
import { decide } from "./ladder";
import type { Activity, Decision, Observation, ProcessTable, SupervisionSettings } from "./types";

export interface SupervisorDeps {
  /** Epoch ms; injected so tests drive time. */
  clock: () => number;
  processes: ProcessTable;
  settings: () => SupervisionSettings;
  journal: StepJournal;
}

/** One sample of an attempt and the ladder's decision for it (already recorded when it is a step). */
export interface Tick {
  observation: Observation;
  decision: Decision;
}

/**
 * The supervision layer's core (HEART-107): a heartbeat per agent attempt, sampled on demand. Each sample classifies
 * the attempt and asks the ladder what to do; a step it decides is recorded on the attempt before it is returned, so
 * the caller acts on a step that is already in the journal. Acting (nudging, killing, escalating) is the caller's.
 */
export class Supervisor {
  private readonly attempts = new Map<string, AttemptMonitor>();

  constructor(private readonly d: SupervisorDeps) {}

  /** Start supervising an attempt; starting one already supervised changes nothing. */
  start(attempt: string): void {
    if (this.attempts.has(attempt)) return;
    this.attempts.set(attempt, new AttemptMonitor(this.d.clock, this.d.processes, this.d.settings));
  }

  end(attempt: string): void {
    this.attempts.delete(attempt);
  }

  supervised(): string[] {
    return [...this.attempts.keys()];
  }

  event(attempt: string): void {
    this.monitor(attempt).event();
  }

  activity(attempt: string, activity: Activity): void {
    this.monitor(attempt).setActivity(activity);
  }

  output(attempt: string, totalBytes: number): void {
    this.monitor(attempt).output(totalBytes);
  }

  /** Sample the attempt, decide, and record the step taken. */
  tick(attempt: string): Tick {
    const m = this.monitor(attempt);
    const observation = m.sample();
    const decision = decide(observation, this.d.journal.steps(attempt));
    if (decision.step !== null) {
      this.d.journal.record({
        attempt,
        step: decision.step,
        state: observation.state,
        reason: decision.reason,
        at: observation.at,
      });
      m.intervened(decision.step);
    }
    return { observation, decision };
  }

  private monitor(attempt: string): AttemptMonitor {
    const m = this.attempts.get(attempt);
    if (!m) throw new Error(`supervision: attempt ${attempt} is not supervised`);
    return m;
  }
}
