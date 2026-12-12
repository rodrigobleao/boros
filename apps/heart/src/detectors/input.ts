import type { BreakerView, Card, DetectorInput, Project } from "@boros/shared";
import type { IdleOutcome } from "../autopilot/anomaly";
import type { StallStep } from "../autopilot/stall";
import type { LoadSignals } from "../scheduler/parallel";
import type { SpendRateDeps } from "./spend-rate";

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
  /** A project's cards as the heart last stored them: the tick reads only eating projects' (HEART-155). */
  knownCards: (project: string) => Card[];
  /** What the 'waiting on a human' detector reads of a project (HEART-155). */
  waitFacts: (project: string, cards: Card[]) => WaitFacts;
  /** Claims a waiting case to act on: true only the first time, across restarts. */
  claimWaiting: (key: string) => boolean;
  /** The heart acts on a project's newly claimed waiting cases: it wakes the head and files what is its own. */
  actOnWaiting: (project: string, cases: WaitingCase[]) => void;
  /** The spend-rate alarm's reads and actions (HEART-168); without them the alarm does not run. */
  spend?: SpendRateDeps;
}

/** A blocked card's last stop, as recorded (ADR 0040). */
export interface CardStop {
  cause: string;
  reason: string;
  stoppedAt: string;
  /** Why the stop has no automatic retry, when recorded. */
  note: string | null;
  /** When the autopilot's escalation ladder climbs it (FIX-61), or null when it does not own the card. */
  ladderAt: string | null;
}

/** What the heart knows of a project for the 'waiting on a human' detector, read once per tick. */
export interface WaitFacts {
  /**
   * The project's eat: `eating` the user turned on; `quota` paused by boros for quota; `finished` an eat that ended by
   * itself; `paused` the user's bask; `idle` never eaten, or eat-locked in settings (FIX-232).
   */
  eat: "eating" | "quota" | "finished" | "paused" | "idle";
  /** Cards running or about to resume. */
  running: number;
  /** Cards with an automatic retry pending. */
  retrying: ReadonlySet<string>;
  /** Cards paused for quota until their wake-up. */
  quotaHeld: ReadonlySet<string>;
  /** Blocked cards' recorded stops. */
  stops: ReadonlyMap<string, CardStop>;
  /** The project's Ready cards in queue order, without the heart's own. */
  ready: readonly Card[];
  /** The question a card in needs_decision waits on, or null when no run of this process waits for an answer. */
  question: (card: string) => string | null;
  /** Why a Ready card legitimately waits, in words, or null when nothing the heart knows of holds it. */
  hold: (card: Card) => string | null;
}

/** A state that waits for a person, past the threshold (HEART-155). */
export interface WaitingCase {
  /** Unique per occurrence: a later wait of the same card is a new case. */
  key: string;
  project: string;
  /** Null for the project's 'Ready cards and nothing running'. */
  card: string | null;
  state: "blocked" | "needs_decision" | "idle";
  since: string;
  minutes: number;
  /** Why it stopped. */
  stopReason: string;
  /** What boros does next by itself, if anything. */
  plan: string;
  /** What it waits for. */
  waitsFor: string;
  /** The heart itself is the cause: nothing a person did or must do explains the wait. */
  heartCause: boolean;
}
