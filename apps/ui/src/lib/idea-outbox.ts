import { IDEA_TEXT_MAX } from "@boros/shared";
import { api } from "./api";

/*
 * Ideas saved on this device and not yet acknowledged by the heart (ADR 0100). The device makes each idea's id, so
 * sending one again is harmless: the heart stores an id once. Flushes never overlap, so an idea is also sent once
 * even when the app start, the online event and Background Sync all fire.
 */

export const IDEA_SYNC_TAG = "boros-ideas";
const STORAGE_KEY = "boros.ideaOutbox";

export interface PendingIdea {
  id: string;
  project: string;
  text: string;
  savedAt: number;
}

/** What storage holds, checked at this boundary: anything else is dropped. */
function parseStored(raw: unknown): PendingIdea[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((e: unknown): PendingIdea[] => {
    const v = e as Partial<PendingIdea> | null;
    return typeof v?.id === "string" &&
      typeof v.project === "string" &&
      typeof v.text === "string" &&
      typeof v.savedAt === "number"
      ? [{ id: v.id, project: v.project, text: v.text, savedAt: v.savedAt }]
      : [];
  });
}

export interface IdeaStorage {
  get: () => string | null;
  set: (value: string) => void;
}

export interface IdeaOutboxDeps {
  request: (method: string, path: string, body?: unknown) => Promise<unknown>;
  storage: IdeaStorage;
  newId: () => string;
  now: () => number;
  /** Asks for a Background Sync, where the browser has one. */
  requestSync?: () => void;
}

/** The heart answered and refused this idea for good: sending it again would never help. */
const refused = (e: unknown): boolean => {
  const status = (e as { status?: unknown } | null)?.status;
  return typeof status === "number" && [400, 404, 409, 413].includes(status);
};

export class IdeaOutbox {
  private entries: readonly PendingIdea[];
  private readonly listeners = new Set<() => void>();
  private flushing: Promise<void> | null = null;

  constructor(private readonly deps: IdeaOutboxDeps) {
    this.entries = this.load();
  }

  readonly snapshot = (): readonly PendingIdea[] => this.entries;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Pending ideas of one project, newest first. */
  of(project: string): PendingIdea[] {
    return this.entries.filter((e) => e.project === project).sort((a, b) => b.savedAt - a.savedAt);
  }

  /** Keeps the idea on the device, then tries to send it; the returned promise ends with that attempt. */
  save(project: string, text: string): Promise<void> {
    const trimmed = text.trim();
    if (trimmed === "" || trimmed.length > IDEA_TEXT_MAX) return Promise.resolve();
    const entry: PendingIdea = { id: this.deps.newId(), project, text: trimmed, savedAt: this.deps.now() };
    this.update([...this.entries, entry]);
    this.deps.requestSync?.();
    return this.flush();
  }

  /** Sends what waits, oldest first, stopping at the first failure that may pass (offline, heart down). */
  flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    this.flushing = this.run().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async run(): Promise<void> {
    for (const entry of [...this.entries].sort((a, b) => a.savedAt - b.savedAt)) {
      try {
        await this.deps.request("POST", `/api/projects/${encodeURIComponent(entry.project)}/ideas`, {
          id: entry.id,
          text: entry.text,
        });
      } catch (e) {
        if (!refused(e)) return;
      }
      this.update(this.entries.filter((x) => x.id !== entry.id));
    }
  }

  private load(): PendingIdea[] {
    try {
      const raw = this.deps.storage.get();
      return raw ? parseStored(JSON.parse(raw)) : [];
    } catch {
      return [];
    }
  }

  private update(entries: readonly PendingIdea[]): void {
    this.entries = entries;
    try {
      this.deps.storage.set(JSON.stringify(entries));
    } catch (e) {
      console.warn("boros: ideas are not kept on this device", e);
    }
    for (const listener of this.listeners) listener();
  }
}

/** The outbox the app uses: local storage, the heart's API, Background Sync when the browser has it. */
export function browserIdeaOutbox(request: IdeaOutboxDeps["request"]): IdeaOutbox {
  return new IdeaOutbox({
    request,
    storage: {
      get: () => window.localStorage.getItem(STORAGE_KEY),
      set: (v) => window.localStorage.setItem(STORAGE_KEY, v),
    },
    newId: () => crypto.randomUUID(),
    now: () => Date.now(),
    requestSync: () => {
      if (!("serviceWorker" in navigator)) return;
      void navigator.serviceWorker.ready
        .then((reg) =>
          (
            reg as ServiceWorkerRegistration & { sync?: { register: (t: string) => Promise<void> } }
          ).sync?.register(IDEA_SYNC_TAG),
        )
        .catch(() => {});
    },
  });
}

let shared: IdeaOutbox | undefined;

/** The one outbox of this app, made on first use (it needs `window`). */
export function ideaOutbox(): IdeaOutbox {
  shared ??= browserIdeaOutbox((method, path, body) => api(method, path, body));
  return shared;
}

/** Sends what waits: at app start, on the online event and when the service worker's Background Sync fires. */
export function syncIdeasWhenReachable(
  outbox: IdeaOutbox,
  target: Window,
  worker: ServiceWorkerContainer | undefined,
): void {
  const flush = () => void outbox.flush();
  flush();
  target.addEventListener("online", flush);
  worker?.addEventListener("message", (e) => {
    if ((e.data as { type?: unknown } | null)?.type === IDEA_SYNC_TAG) flush();
  });
}
