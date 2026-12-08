import type { Digest, DigestDay, DigestItem, DigestKind } from "@boros/shared";

/** Where the heart serves a project's digest; `open` counts the visit as opening it (open rate). */
export function digestPath(project: string, open = false): string {
  return `/api/projects/${encodeURIComponent(project)}/digest${open ? "?open=1" : ""}`;
}

const HEADINGS: Record<DigestKind, string> = {
  decision: "Decisions to audit",
  action: "Actions to undo",
  failure: "Failures",
  parked: "Parked",
  note: "Notes",
  merged: "Merged",
};

export interface DigestSection {
  kind: DigestKind;
  heading: string;
  items: DigestItem[];
}

/** The digest's open items grouped in its order; merged cards are left to `mergedLine`. */
export function digestSections(digest: Digest): DigestSection[] {
  return (["decision", "action", "failure", "parked", "note"] as const)
    .map((kind) => ({ kind, heading: HEADINGS[kind], items: digest.items.filter((i) => i.kind === kind) }))
    .filter((s) => s.items.length > 0);
}

/** Merged cards collapsed into one line, or null when none merged. */
export function mergedLine(digest: Digest): string | null {
  const merged = digest.items.filter((i) => i.kind === "merged");
  return merged.length === 0 ? null : `Merged (${merged.length}): ${merged.map((i) => i.ref).join(", ")}`;
}

/** Today's (the newest day's) open and veto rates as text, or null without data. */
export function ratesLine(stats: DigestDay[]): string | null {
  const day = stats[0];
  if (!day) return null;
  const pct = (r: number | null) => (r === null ? "–" : `${Math.round(r * 100)}%`);
  return `${day.day}: opened ${pct(day.openRate)} · vetoed ${pct(day.vetoRate)} of ${day.audited} audited`;
}

export interface DigestDeps {
  confirm: (question: string) => boolean;
  /** Asks for text; null when the user cancels. */
  prompt: (question: string) => string | null;
  request: (method: string, path: string, body?: unknown) => Promise<unknown>;
}

const itemPath = (project: string, item: DigestItem, verb: string) =>
  `/api/projects/${encodeURIComponent(project)}/digest/items/${item.id}/${verb}`;

/**
 * Act on an item: accept, swap (with one other option the user only confirms; otherwise names it), undo (after a
 * confirmation) or acknowledge. Resolves false when the user cancels; rejects with the heart's error.
 */
export async function actOnItem(
  project: string,
  item: DigestItem,
  verb: "accept" | "swap" | "undo" | "acknowledge",
  deps: DigestDeps,
): Promise<boolean> {
  if (verb === "undo" && !deps.confirm(`Undo ${item.ref}? ${item.detail.split("\n")[0]}`)) return false;
  if (verb !== "swap") {
    await deps.request("POST", itemPath(project, item, verb), {});
    return true;
  }
  const only = item.swapOptions.length === 1 ? item.swapOptions[0] : undefined;
  if (only !== undefined) {
    if (!deps.confirm(`Swap ${item.ref} to "${only}"? A near-term backlog card will implement it.`))
      return false;
    await deps.request("POST", itemPath(project, item, verb), {});
    return true;
  }
  const listed = item.swapOptions.length > 0 ? ` Options: ${item.swapOptions.join(" | ")}.` : "";
  const option = deps.prompt(`Swap ${item.ref} to which option?${listed}`)?.trim();
  if (!option) return false;
  await deps.request("POST", itemPath(project, item, verb), { option });
  return true;
}

/** Acknowledge every open item at once; the heart applies it item by item. */
export async function acknowledgeAll(project: string, deps: Pick<DigestDeps, "request">): Promise<void> {
  await deps.request("POST", `/api/projects/${encodeURIComponent(project)}/digest/ack`, { items: "all" });
}
