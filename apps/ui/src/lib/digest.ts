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
  kind: DigestKind | "pinned";
  heading: string;
  items: DigestItem[];
}

function sectionsOf(items: DigestItem[], kinds: readonly DigestKind[]): DigestSection[] {
  return kinds
    .map((kind) => ({ kind, heading: HEADINGS[kind], items: items.filter((i) => i.kind === kind) }))
    .filter((s) => s.items.length > 0);
}

const isPinned = (i: DigestItem) => i.pinned === true && !i.expired;

/** Pinned decisions (one-way doors, high reversal cost) listed before everything else; null without any. */
export function pinnedSection(digest: Digest): DigestSection | null {
  const items = digest.items.filter(isPinned);
  return items.length === 0 ? null : { kind: "pinned", heading: "Pinned decisions", items };
}

/** The digest's items without the pinned ones, which `pinnedSection` lists first. */
export function unpinnedItems(digest: Digest): DigestItem[] {
  return digest.items.filter((i) => !isPinned(i));
}

/** The digest's open items grouped in its order, pinned decisions first; merged cards are left to `mergedLine`. */
export function digestSections(digest: Digest): DigestSection[] {
  const pinned = pinnedSection(digest);
  const rest = sectionsOf(unpinnedItems(digest), ["decision", "action", "failure", "parked", "note"]);
  return pinned ? [pinned, ...rest] : rest;
}

export interface DigestPageSections {
  /** Pinned decisions, shown before everything else. */
  pinned: DigestSection | null;
  /** Failures and parked cards. */
  exceptions: DigestSection[];
  /** Actions and notes, collapsed; merged cards are left to `mergedLine`. */
  routine: DigestSection[];
  routineCount: number;
}

/** The digest page below its Decisions section, which lists every decision item (`decisionGroups`). */
export function digestPageSections(digest: Digest): DigestPageSections {
  const rest = unpinnedItems(digest);
  const exceptions = sectionsOf(rest, ["failure", "parked"]);
  const routine = sectionsOf(rest, ["action", "note"]);
  const merged = digest.items.filter((i) => i.kind === "merged").length;
  return {
    pinned: pinnedSection(digest),
    exceptions,
    routine,
    routineCount: routine.reduce((n, s) => n + s.items.length, merged),
  };
}

/** How many items still wait for the user's audit: expired items are not open. */
export function auditCount(digest: Digest | undefined): number {
  return digest?.items.filter((i) => !i.expired).length ?? 0;
}

/** The weekly summary of old provisional decisions, or null when the digest carries none. */
export function oldProvisionalLine(digest: Digest): string | null {
  const old = digest.oldProvisional;
  if (!old) return null;
  return `${old.count} provisional decision${old.count === 1 ? "" : "s"} older than a week`;
}

/** Accept every old provisional decision after a confirmation. Resolves false when there is none or the user cancels. */
export async function acceptOldProvisional(
  project: string,
  digest: Digest,
  deps: Pick<DigestDeps, "confirm" | "request">,
): Promise<boolean> {
  const old = digest.oldProvisional;
  if (!old || old.items.length === 0) return false;
  if (!deps.confirm(`Accept ${old.items.length} provisional decisions older than a week?`)) return false;
  await deps.request("POST", `/api/projects/${encodeURIComponent(project)}/digest/accept`, {
    items: old.items,
  });
  return true;
}

/** The old provisional decisions' items, for the per-item swap. */
export function oldProvisionalItems(digest: Digest): DigestItem[] {
  const ids = new Set(digest.oldProvisional?.items ?? []);
  return digest.items.filter((i) => ids.has(i.id) && !i.expired);
}

/** The home shows a project's digest by itself only while its latest one is unopened and has something in it. */
export function showDigestOnHome(project: string, digest: Digest): boolean {
  return digest.project === project && digest.unopened && digest.items.length > 0;
}

export interface OpenDeps {
  request: (method: string, path: string) => Promise<Digest>;
  /** Change the digest already loaded. */
  update: (change: (digest: Digest | undefined) => Digest | undefined) => void;
}

/**
 * The user is looking at the digest: it does not open by itself again, here or on another device. The loaded copy
 * changes at once, so closing and returning before the heart answers does not reopen it.
 */
export async function markDigestOpened(project: string, deps: OpenDeps): Promise<void> {
  deps.update((d) => d && { ...d, unopened: false });
  const fresh = await deps.request("GET", digestPath(project, true));
  deps.update(() => fresh);
}

/** The detail the heart gives a merged item that went in without waiting for the user, at high risk. */
const HIGH_RISK_MERGE = "risk high: merged without waiting for the user";

/** Merged cards collapsed into one line, a high-risk merge marked like the heart's digest text, or null. */
export function mergedLine(digest: Digest): string | null {
  const merged = digest.items.filter((i) => i.kind === "merged");
  if (merged.length === 0) return null;
  const refs = merged.map((i) => (i.detail === HIGH_RISK_MERGE ? `${i.ref} (high risk)` : i.ref));
  return `Merged (${merged.length}): ${refs.join(", ")}`;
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
