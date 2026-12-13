/*
 * Messages written while the head is working. They wait in the chat, under what it is saying, and go out as one
 * message once the turn ends; or at once, interrupting the turn, when the user asks. They live outside the chat
 * component, like the outbox, so they are still there after looking at another tab.
 */

export interface QueuedMessage {
  id: string;
  text: string;
}

export interface ChatQueueDeps {
  /** Sends a message to the chat; called with the queued texts joined. */
  send: (sessionId: string, text: string) => void;
  /** Stops the session's current turn. */
  interrupt: (sessionId: string) => Promise<void>;
}

const EMPTY: readonly QueuedMessage[] = [];

export class ChatQueue {
  private queues = new Map<string, readonly QueuedMessage[]>();
  private readonly listeners = new Set<() => void>();
  private count = 0;

  constructor(private readonly deps: ChatQueueDeps) {}

  /** What waits in a session; the same array until it changes, as React's external stores require. */
  readonly of = (sessionId: string | undefined): readonly QueuedMessage[] =>
    (sessionId && this.queues.get(sessionId)) || EMPTY;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Sends the message now when the head is idle; otherwise it waits for the turn to end. */
  submit(sessionId: string, text: string, working: boolean): void {
    if (!working && this.of(sessionId).length === 0) {
      this.deps.send(sessionId, text);
      return;
    }
    this.set(sessionId, [...this.of(sessionId), { id: `queued-${++this.count}`, text }]);
  }

  /** The head's turn ended: what waited goes out, in the order written, as one message. */
  flush(sessionId: string): void {
    const waiting = this.of(sessionId);
    if (waiting.length === 0) return;
    this.set(sessionId, []);
    this.deps.send(sessionId, waiting.map((m) => m.text).join("\n\n"));
  }

  /** Interrupts the turn and sends what waited, now. Nothing leaves the queue if the interrupt fails. */
  async interruptAndFlush(sessionId: string): Promise<void> {
    await this.deps.interrupt(sessionId);
    this.flush(sessionId);
  }

  /** Takes one message out of the queue; false when it already left. */
  remove(sessionId: string, id: string): boolean {
    const waiting = this.of(sessionId);
    if (!waiting.some((m) => m.id === id)) return false;
    this.set(
      sessionId,
      waiting.filter((m) => m.id !== id),
    );
    return true;
  }

  private set(sessionId: string, list: readonly QueuedMessage[]): void {
    const queues = new Map(this.queues);
    if (list.length === 0) queues.delete(sessionId);
    else queues.set(sessionId, list);
    this.queues = queues;
    for (const l of this.listeners) l();
  }
}
