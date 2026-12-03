import type { ServerMessage } from "@boros/shared";

type Listener = (msg: ServerMessage) => void;

/** In-process event bus: every state change is broadcast to connected UIs. */
export class Hub {
  private listeners = new Set<{ project: string | null | "*"; fn: Listener }>();

  subscribe(project: string | null | "*", fn: Listener): () => void {
    const entry = { project, fn };
    this.listeners.add(entry);
    return () => this.listeners.delete(entry);
  }

  publish(msg: ServerMessage, project: string | null = null): void {
    for (const l of this.listeners) {
      if (l.project === "*" || l.project === project || project === null) {
        try {
          l.fn(msg);
        } catch {
          // A broken socket must never break the heart.
        }
      }
    }
  }
}
