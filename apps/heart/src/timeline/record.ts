import { type CardPhase, type CardStatus, EVENT_DATA, type EventActor } from "@boros/shared";
import type { Db } from "../db/database";
import type { EventLog } from "../events/log";

/** Who did the work of a phase: its session, and the runtime and model that session ran on. */
export interface PhaseWho {
  session?: string | null;
  runtime?: string | null;
  model?: string | null;
}

type PhaseData = ReturnType<(typeof EVENT_DATA)["card.phase_changed"]["parse"]>;

/** The actor an event of a phase is logged under. */
const ACTOR: Record<CardPhase, EventActor> = {
  fang: "fang",
  fix: "fang",
  review: "chew",
  ci: "heart",
  merge: "heart",
  quota: "heart",
};

/**
 * Record a status change the card cache saw (HEART-165): the old status's interval ends and the new one starts at the
 * one event's time. A card the cache did not hold (`was` null) or a change another call already logged records
 * nothing.
 */
export function recordStatusChange(
  events: EventLog,
  project: string,
  card: string,
  was: CardStatus | null,
  now: CardStatus,
): boolean {
  if (was === null || was === now) return false;
  if (events.lastStatusChange(project, card)?.to === now) return false;
  events.append({
    kind: "card.status_changed",
    project,
    card,
    actor: "heart",
    data: { from: was, to: now },
  });
  return true;
}

/**
 * The runner's phases as events (HEART-165, ADR 0072): each stretch of work or wait is a `started` and an `ended`
 * event, so a quota pause, a CI wait or a wait for the user is an interval of its own and working time is never
 * inflated by waiting. Recording never throws: a failure goes to `onError` and the run goes on.
 */
export class CardPhases {
  /** The phases open now (project/card), to end while the card waits inside one and open again after. */
  private readonly live = new Map<string, Map<CardPhase, { who: PhaseWho; end: () => void }>>();

  constructor(
    private readonly db: Db,
    private readonly events: EventLog,
    /** The card's current attempt number (HEART-69), 1 for the first. */
    private readonly attempt: (project: string, card: string) => number,
    private readonly onError: (e: unknown) => void = () => {},
  ) {}

  /** Start a phase; the function returned ends it, once. */
  open(project: string, card: string, phase: CardPhase, who: PhaseWho = {}): () => void {
    const data: PhaseData = {
      phase,
      state: "started",
      attempt: Math.max(1, this.attempt(project, card)),
      session: who.session ?? null,
      runtime: who.runtime ?? null,
      model: who.model ?? null,
    };
    if (!this.append(project, card, data)) return () => {};
    const key = `${project}/${card}`;
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      this.live.get(key)?.delete(phase);
      this.append(project, card, { ...data, state: "ended" });
    };
    const open = this.live.get(key) ?? new Map();
    open.set(phase, { who, end });
    this.live.set(key, open);
    // Ends whichever stretch of this phase is open: a pause ends it and opens it again as a new one.
    return () => this.live.get(key)?.get(phase)?.end();
  }

  /**
   * End every phase open on the card now, for a wait inside them (CI, a quota pause) that is a phase of its own; the
   * function returned opens them again, so no stretch of time is two phases.
   */
  pause(project: string, card: string): () => void {
    const open = [...(this.live.get(`${project}/${card}`) ?? [])];
    for (const [, p] of open) p.end();
    return () => {
      for (const [phase, p] of open) this.open(project, card, phase, p.who);
    };
  }

  /** Run `go` as one phase, ended however it ends. */
  async track<T>(
    project: string,
    card: string,
    phase: CardPhase,
    who: PhaseWho,
    go: () => Promise<T>,
  ): Promise<T> {
    const end = this.open(project, card, phase, who);
    try {
      return await go();
    } finally {
      end();
    }
  }

  /**
   * End the phases a run left open (the heart stopped mid-phase, or a card parked for quota whose pause lasted past
   * its run), each as of now with the attempt, session and model it started with.
   */
  closeOpen(project: string, card: string): number {
    this.live.delete(`${project}/${card}`);
    const open = new Map<CardPhase, PhaseData>();
    const rows = this.db.all<{ data: string }>(
      "SELECT data FROM events WHERE project = ? AND card = ? AND kind = 'card.phase_changed' ORDER BY seq",
      project,
      card,
    );
    for (const row of rows) {
      const data = EVENT_DATA["card.phase_changed"].safeParse(JSON.parse(row.data));
      if (!data.success) continue;
      if (data.data.state === "started") open.set(data.data.phase, data.data);
      else open.delete(data.data.phase);
    }
    let closed = 0;
    for (const data of open.values()) if (this.append(project, card, { ...data, state: "ended" })) closed++;
    return closed;
  }

  private append(project: string, card: string, data: PhaseData): boolean {
    try {
      this.events.append({
        kind: "card.phase_changed",
        project,
        card,
        actor: ACTOR[data.phase],
        data,
      });
      return true;
    } catch (e) {
      this.onError(e);
      return false;
    }
  }
}
