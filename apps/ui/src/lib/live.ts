import type {
  ChatMessage,
  ClientMessage,
  FeastState,
  ServerMessage,
  SessionInfo,
  UsageSnapshot,
} from "@boros/shared";
import type { QueryClient } from "@tanstack/react-query";

type Listener = (m: ServerMessage) => void;

/** One WebSocket to the heart; every message updates the query cache so screens stay live. */
export class Live {
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private retry = 500;
  /** A connection was lost or never made: what the app holds may be stale. */
  private dropped = false;

  constructor(private readonly qc: QueryClient) {}

  connect(): void {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 500;
      // Every update sent meanwhile was missed (a restarted heart, FIX-116): ask for all of it again.
      if (this.dropped) void this.qc.invalidateQueries();
      this.dropped = false;
    };
    ws.onmessage = (e) => {
      const msg = JSON.parse(String(e.data)) as ServerMessage;
      this.apply(msg);
      for (const l of this.listeners) l(msg);
    };
    ws.onclose = () => {
      this.ws = null;
      this.dropped = true;
      setTimeout(() => this.connect(), this.retry);
      this.retry = Math.min(this.retry * 2, 15_000);
    };
  }

  send(msg: ClientMessage): void {
    this.ws?.send(JSON.stringify(msg));
  }

  on(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private apply(msg: ServerMessage): void {
    switch (msg.type) {
      case "chat.message":
        this.qc.setQueryData<ChatMessage[]>(["messages", msg.message.sessionId], (old) =>
          old && !old.some((m) => m.id === msg.message.id) ? [...old, msg.message] : old,
        );
        break;
      case "session.updated":
        this.qc.setQueriesData<SessionInfo[]>({ queryKey: ["sessions"] }, (old) => {
          if (!old) return old;
          const others = old.filter((s) => s.id !== msg.session.id);
          return [msg.session, ...others];
        });
        break;
      case "usage.updated":
        this.qc.setQueryData<UsageSnapshot[]>(["usage"], (old) => [
          ...(old ?? []).filter((u) => u.runtime !== msg.usage.runtime),
          msg.usage,
        ]);
        void this.qc.invalidateQueries({ queryKey: ["state"] });
        break;
      case "feast.updated":
        this.qc.setQueryData<FeastState>(["feast"], msg.feast);
        break;
      case "card.updated":
        void this.qc.invalidateQueries({ queryKey: ["cards", msg.project] });
        break;
      case "actions.updated":
        void this.qc.invalidateQueries({ queryKey: ["state"] });
        break;
      case "notification":
        void this.qc.invalidateQueries({ queryKey: ["state"] });
        void this.qc.invalidateQueries({ queryKey: ["notifications"] });
        break;
      default:
        break;
    }
  }
}
