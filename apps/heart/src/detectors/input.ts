import type { BreakerView, Card, DetectorInput, Project } from "@boros/shared";
import type { IdleOutcome } from "../autopilot/anomaly";
import type { StallStep } from "../autopilot/stall";
import type { LoadSignals } from "../scheduler/parallel";

/** What the heart's tick hands the registry, besides the clock and the event log's window. */
export interface TickInput extends DetectorInput {
  projects: Project[];
  /** The cards the tick read, by project; a project whose cards could not be read is missing. */
  cardsBy: Map<string, Card[]>;
  /** Nothing new may start this tick (a self-update holding, offline, the GitHub budget's reserve, low disk). */
  holding: boolean;
  /** Offline or in the GitHub budget's reserve: the stall watch waits. */
  online: boolean;
  load: LoadSignals;
}

/** What the detectors of the heart's existing checks read and do, from the heart. */
export interface TickDetectorDeps {
  /** The stall watch's pass over one project (FIX-189); it takes its ladder steps itself. */
  watchStalls: (project: Project) => StallStep[];
  /** Whether a stalled card showed progress after `at` (ms), or left the watched statuses. */
  progressed: (project: string, card: string, at: number) => boolean;
  /** The 'nothing running' anomaly check's pass (FIX-189); it starts a card or files a bug itself. */
  checkIdle: (input: TickInput) => IdleOutcome[];
  /** Whether a project's 'nothing running' anomaly still holds. */
  idleHolds: (project: string) => boolean;
  /** A project's circuit breaker (HEART-36). */
  breaker: (project: string) => BreakerView;
}
