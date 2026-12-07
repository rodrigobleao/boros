/* Copying text, and what the copy button reads for a moment afterwards. */

export interface CopyState {
  /** The button last used; null when there is nothing to say. */
  id: string | null;
  failed: boolean;
}

const IDLE: CopyState = { id: null, failed: false };
const FEEDBACK_MS = 2000;

export class CopyStore {
  private state = IDLE;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly write: (text: string) => Promise<void>) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = (): CopyState => this.state;

  async copy(id: string, text: string): Promise<void> {
    let failed = false;
    try {
      await this.write(text);
    } catch (error) {
      failed = true;
      console.error("Could not write to the clipboard:", error);
    }
    clearTimeout(this.timer);
    this.set({ id, failed });
    this.timer = setTimeout(() => this.set(IDLE), FEEDBACK_MS);
  }

  private set(state: CopyState): void {
    this.state = state;
    for (const l of this.listeners) l();
  }
}

export const copyLabel = (state: CopyState, id: string): "Copy" | "Copied" | "Copy failed" =>
  state.id !== id ? "Copy" : state.failed ? "Copy failed" : "Copied";

export const announcement = (state: CopyState): "" | "Copied" | "Copy failed" =>
  state.id === null ? "" : state.failed ? "Copy failed" : "Copied";

// Insecure origins have no navigator.clipboard: the rejection is reported like any other.
export const copies = new CopyStore(async (text) => navigator.clipboard.writeText(text));
