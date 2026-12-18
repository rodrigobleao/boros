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
    this.entries = this.read() ?? [];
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

  /**
   * Keeps the idea on the device and starts sending it. False when it could not be kept (blank, too long, or the
   * browser refused the storage): the caller must then leave what the user typed where it is.
   */
  save(project: string, text: string): boolean {
    const trimmed = text.trim();
    if (trimmed === "" || trimmed.length > IDEA_TEXT_MAX) return false;
    const entry: PendingIdea = { id: this.deps.newId(), project, text: trimmed, savedAt: this.deps.now() };
    if (!this.commit((current) => [...current, entry])) return false;
    this.deps.requestSync?.();
    void this.flush();
    return true;
  }

  /** Sends what waits, oldest first, stopping at the first failure that may pass (offline, heart down). */
  flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    this.flushing = this.run().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  /** Takes the oldest entry again each time, so an idea saved during a flush goes out in the same one. */
  private async run(): Promise<void> {
    for (;;) {
      this.refresh();
      const entry = [...this.entries].sort((a, b) => a.savedAt - b.savedAt)[0];
      if (!entry) return;
      try {
        await this.deps.request("POST", `/api/projects/${encodeURIComponent(entry.project)}/ideas`, {
          id: entry.id,
          text: entry.text,
        });
      } catch (e) {
        if (!refused(e)) return;
      }
      this.commit((current) => current.filter((x) => x.id !== entry.id));
    }
  }

  /** What the device holds; null when the storage cannot be read. */
  private read(): PendingIdea[] | null {
    try {
      const raw = this.deps.storage.get();
      return raw ? parseStored(JSON.parse(raw)) : [];
    } catch (e) {
      console.warn("boros: the ideas kept on this device could not be read", e);
      return null;
    }
  }

  /** Another window of the app may have saved or sent ideas since: the device's copy is the truth. */
  private refresh(): void {
    const stored = this.read();
    if (stored) this.entries = stored;
  }

  private commit(change: (current: readonly PendingIdea[]) => readonly PendingIdea[]): boolean {
    this.refresh();
    const next = change(this.entries);
    try {
      this.deps.storage.set(JSON.stringify(next));
    } catch (e) {
      console.warn("boros: ideas are not kept on this device", e);
      return false;
    }
    this.entries = next;
    for (const listener of this.listeners) listener();
    return true;
  }
}

/** What the capture form does with a tap on Save as idea: the draft goes only once the idea is on the device. */
export function saveIdeaAction(opts: {
  outbox: Pick<IdeaOutbox, "save">;
  project: string | undefined;
  text: string;
  onSaved: (note: string) => void;
  onFailed: (note: string) => void;
}): void {
  if (!opts.project || opts.text.trim() === "") return;
  if (opts.outbox.save(opts.project, opts.text)) opts.onSaved("Idea saved");
  else
    opts.onFailed(
      opts.text.trim().length > IDEA_TEXT_MAX
        ? `An idea can have up to ${IDEA_TEXT_MAX} characters.`
        : "The idea could not be kept on this device.",
    );
}

/** The project the capture form starts with: the one chosen, else the last one opened, else the first. */
export function captureProject(opts: {
  chosen: string | null;
  remembered: string | null;
  slugs: readonly string[];
}): string | undefined {
  if (opts.chosen) return opts.chosen;
  if (opts.remembered && opts.slugs.includes(opts.remembered)) return opts.remembered;
  return opts.slugs[0];
}

const PROJECTS_KEY = "boros.ideaProjects";
const LAST_PROJECT_KEY = "boros.project";

/** The projects seen the last time the heart answered, so capture works when it cannot. */
export function rememberProjects(storage: Pick<Storage, "setItem">, slugs: readonly string[]): void {
  try {
    storage.setItem(PROJECTS_KEY, JSON.stringify(slugs));
  } catch (e) {
    console.warn("boros: the project list is not kept on this device", e);
  }
}

export function rememberedProjects(storage: Pick<Storage, "getItem">): {
  slugs: string[];
  last: string | null;
} {
  let slugs: string[] = [];
  try {
    const raw: unknown = JSON.parse(storage.getItem(PROJECTS_KEY) ?? "[]");
    if (Array.isArray(raw)) slugs = raw.filter((x): x is string => typeof x === "string");
  } catch (e) {
    console.warn("boros: the remembered projects could not be read", e);
  }
  return { slugs, last: storage.getItem(LAST_PROJECT_KEY) };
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
        .catch((e) => console.warn("boros: Background Sync is not available", e));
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
