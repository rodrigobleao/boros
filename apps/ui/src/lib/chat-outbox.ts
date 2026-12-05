import type { ChatMessage } from "@boros/shared";

/*
 * Messages the user sent that the chat shows before the heart's stored copy arrives: one tick while sending, two
 * once the heart accepts the POST, an error and a resend when it fails. They live outside the chat component, so
 * a failed message is still there after looking at another tab.
 */

export type SendState = { status: "sending" } | { status: "accepted" } | { status: "failed"; error: string };

export interface OutboxEntry {
  key: string;
  sessionId: string;
  text: string;
  sentAt: number;
  /** Ids of the messages that cannot be this one's stored copy; null when the list had not loaded yet. */
  known: readonly string[] | null;
  state: SendState;
}

export type TimelineItem = { kind: "stored"; message: ChatMessage } | { kind: "local"; entry: OutboxEntry };

/** How far the phone's clock may run ahead of the heart's, when only the time can identify a stored copy. */
const CLOCK_SKEW_MS = 60_000;

export const sendMark = (state: SendState): "" | "✓" | "✓✓" =>
  state.status === "sending" ? "✓" : state.status === "accepted" ? "✓✓" : "";

/** Whether the stored text is the sent one, allowing for the secrets the heart masks before storing it. */
function sameText(stored: string, sent: string): boolean {
  if (stored === sent) return true;
  const parts = stored.split(/\[REDACTED[^\]]*\]/);
  if (parts.length === 1) return false;
  const head = parts[0] ?? "";
  const tail = parts[parts.length - 1] ?? "";
  if (!sent.startsWith(head) || !sent.endsWith(tail)) return false;
  let from = head.length;
  for (const part of parts.slice(1, -1)) {
    const found = sent.indexOf(part, from);
    if (found === -1) return false;
    from = found + part.length;
  }
  return from <= sent.length - tail.length;
}

function canBeCopy(message: ChatMessage, entry: OutboxEntry): boolean {
  if (message.role !== "user" || message.sessionId !== entry.sessionId) return false;
  if (entry.known ? entry.known.includes(message.id) : Date.parse(message.at) < entry.sentAt - CLOCK_SKEW_MS)
    return false;
  return sameText(message.text, entry.text);
}

/** The stored copy of each entry that has one, by entry key. Every stored message stands for one entry only. */
function storedCopies(messages: ChatMessage[], entries: readonly OutboxEntry[]): Map<string, string> {
  const copies = new Map<string, string>();
  const claimed = new Set<string>();
  // A message on its way claims a copy before a failed one with the same text.
  const byClaim = [...entries].sort(
    (a, b) => Number(a.state.status === "failed") - Number(b.state.status === "failed"),
  );
  for (const entry of byClaim) {
    const copy = messages.find((m) => !claimed.has(m.id) && canBeCopy(m, entry));
    if (!copy) continue;
    claimed.add(copy.id);
    copies.set(entry.key, copy.id);
  }
  return copies;
}

/**
 * What the chat lists: the heart's messages, and every entry still without a stored copy right after the messages
 * that were there when it was sent.
 */
export function timeline(messages: ChatMessage[], entries: readonly OutboxEntry[]): TimelineItem[] {
  const copies = storedCopies(messages, entries);
  const after = new Map<number, OutboxEntry[]>();
  for (const entry of entries) {
    if (copies.has(entry.key)) continue;
    let position = messages.length;
    if (entry.known) {
      // A copy that stands for another entry arrived after that one was sent: this one stays below it.
      const known = new Set([...entry.known, ...copies.values()]);
      position = 0;
      messages.forEach((m, i) => {
        if (known.has(m.id)) position = i + 1;
      });
    }
    after.set(position, [...(after.get(position) ?? []), entry]);
  }
  const local = (position: number): TimelineItem[] =>
    (after.get(position) ?? []).map((entry) => ({ kind: "local", entry }));
  return [
    ...local(0),
    ...messages.flatMap((message, i): TimelineItem[] => [{ kind: "stored", message }, ...local(i + 1)]),
  ];
}

export interface OutboxDeps {
  request: (method: string, path: string, body?: unknown) => Promise<unknown>;
  now: () => number;
}

export class Outbox {
  private entries: readonly OutboxEntry[] = [];
  private readonly listeners = new Set<() => void>();
  private count = 0;

  constructor(private readonly deps: OutboxDeps) {}

  /** The same array until something changes, as React's external stores require. */
  readonly snapshot = (): readonly OutboxEntry[] => this.entries;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** `messages` is the session's list as shown when the user pressed Send. */
  send(sessionId: string, text: string, messages: ChatMessage[] | undefined): Promise<void> {
    const entry: OutboxEntry = {
      key: `local-${++this.count}`,
      sessionId,
      text,
      sentAt: this.deps.now(),
      known: messages?.map((m) => m.id) ?? null,
      state: { status: "sending" },
    };
    this.update([...this.entries, entry]);
    return this.post(entry);
  }

  /** Sends a failed message again, now at the end of the chat. */
  resend(key: string, messages: ChatMessage[] | undefined): Promise<void> {
    const failed = this.entries.find((e) => e.key === key);
    if (failed?.state.status !== "failed") return Promise.resolve();
    const entry: OutboxEntry = {
      ...failed,
      sentAt: this.deps.now(),
      known: messages?.map((m) => m.id) ?? null,
      state: { status: "sending" },
    };
    this.update([...this.entries.filter((e) => e.key !== key), entry]);
    return this.post(entry);
  }

  /** Forgets the entries whose stored copy is in the session's list. */
  settle(sessionId: string, messages: ChatMessage[]): void {
    const copies = storedCopies(
      messages,
      this.entries.filter((e) => e.sessionId === sessionId),
    );
    if (copies.size === 0) return;
    const taken = [...copies.values()];
    this.update(
      this.entries
        .filter((e) => !copies.has(e.key))
        .map((e) => (e.sessionId === sessionId && e.known ? { ...e, known: [...e.known, ...taken] } : e)),
    );
  }

  private async post(entry: OutboxEntry): Promise<void> {
    try {
      await this.deps.request("POST", "/api/chat", { sessionId: entry.sessionId, text: entry.text });
      this.setState(entry.key, { status: "accepted" });
    } catch (e) {
      this.setState(entry.key, { status: "failed", error: e instanceof Error ? e.message : String(e) });
    }
  }

  private setState(key: string, state: SendState): void {
    // The stored copy may have settled the entry before the POST returned.
    if (!this.entries.some((e) => e.key === key)) return;
    this.update(this.entries.map((e) => (e.key === key ? { ...e, state } : e)));
  }

  private update(entries: readonly OutboxEntry[]): void {
    this.entries = entries;
    for (const listener of this.listeners) listener();
  }
}
