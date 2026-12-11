/**
 * Optimistic board changes: what the user asked for shows at once, with a loader, until the heart reports it. The
 * server's cards are never modified: a change is laid over them, so rolling it back is just dropping it.
 */
import type { Card, EditCardRequest } from "@boros/shared";

export const CONFIRM_TIMEOUT_MS = 30_000;
/** How often the cards are asked for while a change waits, in case a live update is missed. */
export const POLL_MS = 3_000;

export type Change =
  | { kind: "bite" }
  | { kind: "retry" }
  | { kind: "approve" }
  | { kind: "promote" }
  | { kind: "cancel" }
  | { kind: "edit"; changes: EditCardRequest };

export type PendingChange = Change & { cardId: string };

/** What the heart's answer to a request means for its change. */
export type Reply =
  /** Delivered; the card list has yet to show it, within the time limit. */
  | { kind: "sent" }
  /** The heart took it on; the new status may take long (a merge waits for CI), so there is no time limit. */
  | { kind: "accepted" }
  /** Done. */
  | { kind: "confirmed" }
  | { kind: "refused"; reason: string };

export interface Notice {
  project: string;
  cardId: string;
  text: string;
}

export interface BoardView {
  cards: Card[];
  /** The ids of the cards that still wait for the heart. */
  pending: Set<string>;
  /** The ids of the cards taken off the board that still wait for the heart. */
  removing: string[];
}

/** Whether the heart's card shows that the change happened. */
function isConfirmed(change: PendingChange, card: Card | undefined): boolean {
  if (change.kind === "cancel") return !card || card.status === "cancelled";
  if (!card) return false;
  switch (change.kind) {
    case "bite":
      return card.status !== "ready";
    case "retry":
      return card.status !== "blocked";
    case "promote":
      return card.status !== "backlog";
    case "approve":
      return card.status !== "awaiting_approval";
    case "edit": {
      const patched = apply(change, card);
      return (
        patched.title === card.title &&
        patched.description === card.description &&
        patched.backlog === card.backlog &&
        patched.tokenBudget === card.tokenBudget &&
        patched.priorityCritical === card.priorityCritical &&
        // The defaults stand for an absent field: removing a rank (null) is confirmed by a card without one.
        (patched.priority ?? "normal") === (card.priority ?? "normal") &&
        (patched.rank ?? null) === (card.rank ?? null)
      );
    }
  }
}

/** The card as it should look while the change waits. */
function apply(change: Exclude<PendingChange, { kind: "cancel" }>, card: Card): Card {
  switch (change.kind) {
    case "bite":
      return { ...card, status: "in_progress" };
    case "retry":
      return { ...card, status: "ready" };
    case "promote":
      return { ...card, status: "ready", backlog: undefined };
    case "approve":
      // Merging at once, without the Approve button, until the heart reports the merge or its failure.
      return { ...card, status: "merging" };
    case "edit": {
      const { lane, ...fields } = change.changes;
      const given = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
      return { ...card, ...given, ...(lane ? { backlog: lane } : {}) };
    }
  }
}

/** The heart's cards with the waiting changes laid over them; a change the cards already show is left out. */
export function viewBoard(cards: Card[], changes: PendingChange[]): BoardView {
  const byId = new Map(changes.map((c) => [c.cardId, c]));
  const pending = new Set<string>();
  const removing: string[] = [];
  const shown = cards.flatMap((card) => {
    const change = byId.get(card.id);
    if (!change || isConfirmed(change, card)) return [card];
    pending.add(card.id);
    if (change.kind !== "cancel") return [apply(change, card)];
    removing.push(card.id);
    return [];
  });
  return { cards: shown, pending, removing };
}

interface Entry {
  project: string;
  change: PendingChange;
  timeout: ReturnType<typeof setTimeout> | undefined;
}

interface State {
  entries: readonly Entry[];
  notices: readonly Notice[];
}

export class OptimisticBoard {
  private state: State = { entries: [], notices: [] };
  private readonly listeners = new Set<() => void>();
  private poll: ReturnType<typeof setInterval> | undefined;
  private readonly loadErrors = new Map<string, string>();

  constructor(private readonly deps: { load: (project: string) => Promise<Card[]> }) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Replaced, never mutated, on every change: usable as an external store's snapshot. */
  readonly snapshot = (): object => this.state;

  changes(project: string): PendingChange[] {
    return this.state.entries.filter((e) => e.project === project).map((e) => e.change);
  }

  notices(project: string): Notice[] {
    return this.state.notices.filter((n) => n.project === project);
  }

  dismiss(project: string): void {
    this.set({ ...this.state, notices: this.state.notices.filter((n) => n.project !== project) });
  }

  /**
   * Show the change now and send it. It ends when the cards show it or the reply confirms it; a refusal, a failed
   * request or no confirmation in time rolls it back with a notice. A newer change of the same card replaces it.
   */
  async run(project: string, cardId: string, change: Change, send: () => Promise<Reply>): Promise<void> {
    const entry: Entry = { project, change: { ...change, cardId }, timeout: undefined };
    entry.timeout = setTimeout(() => this.rollBack(entry, this.timeoutReason(project)), CONFIRM_TIMEOUT_MS);
    const same = (x: { project: string; cardId: string }) => x.project === project && x.cardId === cardId;
    for (const e of this.state.entries)
      if (same({ project: e.project, cardId: e.change.cardId })) clearTimeout(e.timeout);
    this.set({
      entries: [
        ...this.state.entries.filter((e) => !same({ project: e.project, cardId: e.change.cardId })),
        entry,
      ],
      notices: this.state.notices.filter((n) => !same(n)),
    });
    this.startPolling();
    let reply: Reply;
    try {
      reply = await send();
    } catch (e) {
      this.rollBack(entry, e instanceof Error ? e.message : String(e));
      return;
    }
    switch (reply.kind) {
      case "sent":
        break;
      case "accepted":
        clearTimeout(entry.timeout);
        break;
      case "confirmed":
        this.end([entry]);
        break;
      case "refused":
        this.rollBack(entry, reply.reason);
        break;
    }
  }

  /** Take in the heart's cards: the changes they show are over. */
  observe(project: string, cards: Card[]): void {
    const done = this.state.entries.filter(
      (e) =>
        e.project === project &&
        isConfirmed(
          e.change,
          cards.find((c) => c.id === e.change.cardId),
        ),
    );
    this.end(done);
  }

  private timeoutReason(project: string): string {
    const why = this.loadErrors.get(project);
    const base = `the heart did not confirm within ${CONFIRM_TIMEOUT_MS / 1000} seconds`;
    return why ? `${base} (could not load the board: ${why})` : base;
  }

  private rollBack(entry: Entry, reason: string): void {
    // A late answer to a change that already ended or was replaced says nothing about the board now.
    if (!this.state.entries.includes(entry)) return;
    const { cardId } = entry.change;
    const text = reason.startsWith(`${cardId} `) ? reason : `${cardId}: ${reason}`;
    this.end([entry], { project: entry.project, cardId, text });
  }

  private end(ended: Entry[], notice?: Notice): void {
    const present = ended.filter((e) => this.state.entries.includes(e));
    if (present.length === 0) return;
    for (const e of present) clearTimeout(e.timeout);
    this.set({
      entries: this.state.entries.filter((e) => !present.includes(e)),
      notices: notice ? [...this.state.notices, notice] : this.state.notices,
    });
    if (this.state.entries.length === 0) {
      clearInterval(this.poll);
      this.poll = undefined;
      this.loadErrors.clear();
    }
  }

  private startPolling(): void {
    this.poll ??= setInterval(() => {
      for (const project of new Set(this.state.entries.map((e) => e.project))) void this.refresh(project);
    }, POLL_MS);
  }

  private async refresh(project: string): Promise<void> {
    try {
      const cards = await this.deps.load(project);
      this.loadErrors.delete(project);
      this.observe(project, cards);
    } catch (e) {
      // Reported with the timeout, if the change gets that far; the next poll tries again.
      this.loadErrors.set(project, e instanceof Error ? e.message : String(e));
    }
  }

  private set(state: State): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}
