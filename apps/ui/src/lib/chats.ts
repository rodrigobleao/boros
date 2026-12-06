import type { CardDetails, SessionInfo } from "@boros/shared";
import type { PendingAction } from "./hooks";

/** A project's head chats (ADR 0027) as the sidebar shows them. */
export interface SidebarChats {
  /** The current Boros Head: pinned first. */
  boros: SessionInfo | undefined;
  /** Card chats and free chats still open, oldest first. There is no limit. */
  open: SessionInfo[];
}

const byStart = (a: SessionInfo, b: SessionInfo) => a.startedAt.localeCompare(b.startedAt);

export function sidebarChats(sessions: SessionInfo[]): SidebarChats {
  const heads = sessions.filter((s) => s.kind === "head" && s.chat && !s.chat.archivedAt);
  const boros = heads
    .filter((s) => s.chat?.kind === "boros")
    .sort(byStart)
    .at(-1);
  return { boros, open: heads.filter((s) => s.chat?.kind !== "boros").sort(byStart) };
}

/** Chats that left the sidebar (archived by the user, or their card finished), newest first. */
export function historyChats(sessions: SessionInfo[]): SessionInfo[] {
  return sessions
    .filter((s) => s.kind === "head" && s.chat?.archivedAt)
    .sort((a, b) => (b.chat?.archivedAt ?? "").localeCompare(a.chat?.archivedAt ?? ""));
}

/**
 * What waits in a chat: what its own head asked, and a fang's write or widening request in that fang's chat. Items with
 * no recorded chat (older ones) show in the project's Boros Head.
 */
export function pendingFor(pending: PendingAction[], session: SessionInfo): PendingAction[] {
  const isBoros = session.kind === "global" || (session.kind === "head" && session.chat?.kind === "boros");
  return pending.filter((a) =>
    a.sessionId ? a.sessionId === session.id : isBoros && a.project === session.project,
  );
}

/** The header's counter: every pending item, whichever chat shows it. */
export function pendingTotal(approvals: readonly unknown[], pending: readonly unknown[]): number {
  return approvals.length + pending.length;
}

/** Which chats have something the user has not seen: a reply or a message arrived while another tab was open. */
export class UnreadTracker {
  private unread = new Set<string>();
  private current: string | null = null;
  private listeners = new Set<() => void>();

  /** The chat on screen is read as it arrives. */
  open(sessionId: string | null): void {
    this.current = sessionId;
    if (sessionId && this.unread.delete(sessionId)) this.emit();
  }

  /** A message arrived; the user's own never marks a chat. */
  onMessage(sessionId: string, role: string): void {
    if (role === "user" || sessionId === this.current || this.unread.has(sessionId)) return;
    this.unread.add(sessionId);
    this.emit();
  }

  has(sessionId: string): boolean {
    return this.unread.has(sessionId);
  }

  count(): number {
    return this.unread.size;
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  /** A snapshot that changes whenever the set does. */
  snapshot = (): string => [...this.unread].sort().join(",");

  private emit(): void {
    for (const l of this.listeners) l();
  }
}

export interface CardChatLink {
  label: string;
  session: string;
  /** The route that opens it: an interview chat, or a fang's or reviewer's session. */
  to: "/p/$project/chat/$session" | "/p/$project/fang/$session";
}

/** The chats a card's details link to: its interview chat, its fang and its review. */
export function cardChatLinks(d: Pick<CardDetails, "chat" | "fang" | "review">): CardChatLink[] {
  return [
    ...(d.chat
      ? [{ label: "Interview chat", session: d.chat, to: "/p/$project/chat/$session" as const }]
      : []),
    ...(d.fang ? [{ label: "Fang", session: d.fang, to: "/p/$project/fang/$session" as const }] : []),
    ...(d.review ? [{ label: "Review", session: d.review, to: "/p/$project/fang/$session" as const }] : []),
  ];
}

/** A chat's title as the user reads it: a project's Boros Head is always "Boros Head". */
export function chatTitle(s: SessionInfo): string {
  return s.kind === "head" || s.kind === "global"
    ? s.chat && s.chat.kind !== "boros"
      ? s.title
      : "Boros Head"
    : s.title;
}
