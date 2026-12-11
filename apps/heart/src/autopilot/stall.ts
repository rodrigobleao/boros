import type { Card, CardStatus, Project } from "@boros/shared";
import type { Db } from "../db/database";
import { DbStepJournal } from "../supervision/journal";
import { Supervisor } from "../supervision/supervisor";

/** A card in one of the watched statuses with no progress event for this long is stalled (FIX-189). */
export const CARD_STALL_MINUTES = 30;

/** The statuses of a card whose run goes on: one that shows no progress there for too long climbs the ladder. */
const WATCHED: ReadonlySet<CardStatus> = new Set<CardStatus>(["in_progress", "review", "merging"]);

/**
 * Why a watched card shows no progress without being stalled:
 * - `owned`: another watcher owns its progress now (a fang turn under the HEART-66 watchdog, the merge queue), so it
 *   counts as progress on every tick;
 * - `quota`, `network`, `user`: a wait, which never counts toward a stall (as for an agent attempt, HEART-107).
 */
export type CardWait = "owned" | "quota" | "network" | "user";

export interface StallDeps {
  db: Db;
  now: () => Date;
  /** What the card shows of its progress now (its status, its sessions' last message…): a change is a progress event. */
  progress: (project: string, card: Card) => string;
  /** Why the card shows no progress without being stalled, or null. */
  waiting: (project: string, card: Card) => CardWait | null;
  /** Ladder step (a): tell whoever runs the card that it shows no progress. */
  nudge: (project: Project, card: Card, reason: string) => void;
  /** Ladder step (b): stop whatever runs the card (if anything) and resume it on its branch. */
  killAndResume: (project: Project, card: Card, reason: string) => void;
  /** Ladder step (c): the card is blocked with cause `stalled` and no automatic retry, so the escalation ladder owns it. */
  escalate: (project: Project, card: Card, reason: string) => void;
}

/** One ladder step the watch took on a card. */
export interface StallStep {
  card: string;
  step: "nudge" | "kill-and-resume" | "escalate";
  reason: string;
}

interface Watched {
  attempt: string;
  marker: string;
  wait: CardWait | null;
  /** When the watch last saw progress (ms). */
  progressAt: number;
}

/**
 * The stall watch of cards in progress, in review or merging (FIX-189), through the supervision layer (HEART-107):
 * each such card is one supervised attempt, sampled on every tick. Any change in what the card shows of its progress is
 * an agent event; a card with none for CARD_STALL_MINUTES climbs the supervision ladder: it is nudged, then its run is
 * killed and resumed, then it escalates, which blocks it with cause `stalled` for the autopilot's escalation ladder
 * (FIX-61). Each step is recorded in `supervision_steps`. A card that leaves the watched statuses ends its attempt;
 * when it comes back, a new attempt starts.
 */
export class CardStallWatch {
  readonly supervisor: Supervisor;
  private readonly watched = new Map<string, Watched>();

  constructor(private readonly d: StallDeps) {
    this.supervisor = new Supervisor({
      clock: () => d.now().getTime(),
      // Cards have no tool process of their own: a fang's tools are its turn's, which the HEART-66 watchdog owns.
      processes: { read: () => null },
      settings: () => ({ stallMinutes: CARD_STALL_MINUTES, toolStallMinutes: 0, attemptCapMinutes: 0 }),
      journal: new DbStepJournal(d.db),
    });
  }

  /** The attempt id the watch supervises a card under now, or null when it does not watch it. */
  attemptOf(project: string, card: string): string | null {
    return this.watched.get(`${project}/${card}`)?.attempt ?? null;
  }

  /** Whether the card showed progress after `at` (ms), or left the watched statuses: its stall is over. */
  progressedSince(project: string, card: string, at: number): boolean {
    const w = this.watched.get(`${project}/${card}`);
    return w === undefined || w.progressAt > at;
  }

  /** Sample every watched card of the project, and take the ladder step each one is due. */
  check(project: Project, cards: Card[]): StallStep[] {
    const steps: StallStep[] = [];
    const here = new Set<string>();
    for (const card of cards) {
      if (!WATCHED.has(card.status)) continue;
      const key = `${project.slug}/${card.id}`;
      here.add(key);
      const marker = this.d.progress(project.slug, card);
      const wait = this.d.waiting(project.slug, card);
      let w = this.watched.get(key);
      if (!w) {
        w = {
          attempt: `card:${key}@${this.d.now().toISOString()}`,
          marker,
          wait: null,
          progressAt: this.d.now().getTime(),
        };
        this.watched.set(key, w);
        this.supervisor.start(w.attempt);
      } else if (w.marker !== marker || wait === "owned") {
        w.marker = marker;
        w.progressAt = this.d.now().getTime();
        this.supervisor.event(w.attempt);
      }
      if (wait !== w.wait) {
        this.supervisor.activity(
          w.attempt,
          wait === "quota" || wait === "network" || wait === "user" ? { kind: wait } : { kind: "working" },
        );
        w.wait = wait;
      }
      const { decision } = this.supervisor.tick(w.attempt);
      if (decision.step === null) continue;
      const reason = `${card.id} has been ${card.status.replace("_", " ")} with no progress event for ${CARD_STALL_MINUTES} minutes: ${decision.reason}`;
      if (decision.step === "kill-and-resume") {
        this.d.killAndResume(project, card, reason);
        steps.push({ card: card.id, step: "kill-and-resume", reason });
      } else if (decision.step === "escalate") {
        this.d.escalate(project, card, reason);
        steps.push({ card: card.id, step: "escalate", reason });
      } else {
        // A wrap-up needs an attempt cap, which cards have none of: any other step is a nudge.
        this.d.nudge(project, card, reason);
        steps.push({ card: card.id, step: "nudge", reason });
      }
    }
    for (const [key, w] of this.watched)
      if (key.startsWith(`${project.slug}/`) && !here.has(key)) {
        this.supervisor.end(w.attempt);
        this.watched.delete(key);
      }
    return steps;
  }
}
