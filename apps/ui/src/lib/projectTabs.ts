import type { ProjectStatus } from "@boros/shared";

const KEY = "boros.pinnedProjects";

/** The label and the colour role of each project state's dot. */
export const PROJECT_DOT: Record<ProjectStatus, { label: string; className: string }> = {
  needs_you: { label: "needs you", className: "bg-status-attention" },
  blocked: { label: "blocked", className: "bg-status-blocked" },
  running: { label: "running", className: "bg-status-running" },
  idle: { label: "idle", className: "bg-status-idle" },
};

/** Pinned projects first; each group keeps the registry's order. */
export function orderProjects<P extends { slug: string }>(
  projects: readonly P[],
  pinned: readonly string[],
): P[] {
  const first = projects.filter((p) => pinned.includes(p.slug));
  return [...first, ...projects.filter((p) => !pinned.includes(p.slug))];
}

type PinStorage = Pick<Storage, "getItem" | "setItem">;

function read(storage: PinStorage): string[] {
  try {
    const value: unknown = JSON.parse(storage.getItem(KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch (e) {
    console.warn("could not read the pinned projects; showing the registry order", e);
    return [];
  }
}

/** The slugs the user pinned, kept in the browser's storage. */
export class PinnedProjects {
  private pinned: readonly string[] | null = null;
  private listeners = new Set<() => void>();

  /** The storage is asked for when first needed: it does not exist outside a browser. */
  constructor(private readonly storage: () => PinStorage) {}

  snapshot = (): readonly string[] => {
    this.pinned ??= read(this.storage());
    return this.pinned;
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  toggle = (slug: string): void => {
    const now = this.snapshot();
    this.pinned = now.includes(slug) ? now.filter((s) => s !== slug) : [...now, slug];
    try {
      this.storage().setItem(KEY, JSON.stringify(this.pinned));
    } catch (e) {
      console.warn("could not save the pinned projects; they last until the page is reloaded", e);
    }
    for (const listener of this.listeners) listener();
  };
}

/** Scrolls a tab fully into its row: browsers may leave a focused link half hidden. */
export function revealTab(tab: Pick<Element, "scrollIntoView">): void {
  tab.scrollIntoView({ block: "nearest", inline: "nearest" });
}
