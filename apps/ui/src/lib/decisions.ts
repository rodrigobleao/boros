import { type Decision, type DigestItem, decisionState } from "@boros/shared";

/** The id of the Digest page's Decisions section. */
export const DECISIONS_SECTION = "decisions";

/** Where a link to a project's decisions leads: the Digest's Decisions section. */
export function decisionsPath(project: string): {
  to: "/p/$project/digest";
  params: { project: string };
  hash: string;
} {
  return { to: "/p/$project/digest", params: { project }, hash: DECISIONS_SECTION };
}

/** Where the heart lists a project's decisions, or one card's. */
export function decisionsApiPath(project: string, card?: string): string {
  const base = `/api/projects/${encodeURIComponent(project)}/decisions`;
  return card ? `${base}?card=${encodeURIComponent(card)}` : base;
}

/** The cards that hold decisions, in the order they first appear. */
export function decisionCards(decisions: Decision[]): string[] {
  return [...new Set(decisions.map((d) => d.card))];
}

/** A decision as a row of the list: newest first, with what the user may still do with it. */
export interface DecisionRow {
  decision: Decision;
  state: ReturnType<typeof decisionState>;
  canAccept: boolean;
  canSwap: boolean;
}

export function decisionRows(decisions: Decision[], card?: string): DecisionRow[] {
  return decisions
    .filter((d) => !card || d.card === card)
    .slice()
    .reverse()
    .map((decision) => {
      const state = decisionState(decision);
      return { decision, state, canAccept: state === "provisional", canSwap: state !== "swapped" };
    });
}

/**
 * A decision of the Digest's list: its record, the digest item that waits for its audit, or both. An item alone is
 * one whose record is not loaded.
 */
export type DecisionEntry = { id: string } & (
  | { row: DecisionRow; item: DigestItem | null }
  | { row: null; item: DigestItem }
);

export interface DecisionGroups {
  important: DecisionEntry[];
  other: DecisionEntry[];
}

/**
 * Every decision once, newest first within each group. A decision is important when it is a one-way door or was
 * taken with low confidence, and was not swapped away; one whose record is not loaded counts as important, so nothing
 * is hidden by mistake.
 */
export function decisionGroups(decisions: Decision[], items: DigestItem[], card?: string): DecisionGroups {
  const waiting = new Map(items.filter((i) => i.kind === "decision").map((i) => [i.ref, i]));
  const recorded = new Set(decisions.map((d) => d.id));
  const unloaded: DecisionEntry[] = [...waiting.values()]
    .filter((i) => !recorded.has(i.ref) && (!card || i.card === card))
    .map((item) => ({ id: item.ref, row: null, item }));
  const listed: DecisionEntry[] = decisionRows(decisions, card).map((row) => ({
    id: row.decision.id,
    row,
    item: waiting.get(row.decision.id) ?? null,
  }));
  const isImportant = ({ row }: DecisionEntry) =>
    !row ||
    (row.state !== "swapped" && (row.decision.door === "one-way" || row.decision.confidence === "low"));
  const all = [...unloaded, ...listed];
  return { important: all.filter(isImportant), other: all.filter((e) => !isImportant(e)) };
}

/** The options a decision may be swapped to. */
export function swapTargets(d: Pick<Decision, "options" | "choice">): string[] {
  const choice = d.choice.trim().toLowerCase();
  return d.options.filter((o) => o.trim().toLowerCase() !== choice);
}

export interface DecisionDeps {
  confirm: (question: string) => boolean;
  /** Asks for text; null when the user cancels. */
  prompt: (question: string) => string | null;
  request: (method: string, path: string, body?: unknown) => Promise<unknown>;
}

export async function acceptDecision(id: string, deps: Pick<DecisionDeps, "request">): Promise<void> {
  await deps.request("POST", `/api/decisions/${encodeURIComponent(id)}/accept`);
}

/**
 * Swap a decision. With one other option the user only confirms; otherwise the user names the option. Resolves
 * false when the user cancels; rejects with the heart's error.
 */
export async function swapDecision(d: Decision, deps: DecisionDeps): Promise<boolean> {
  const targets = swapTargets(d);
  const path = `/api/decisions/${encodeURIComponent(d.id)}/swap`;
  const only = targets.length === 1 ? targets[0] : undefined;
  if (only !== undefined) {
    if (!deps.confirm(`Swap ${d.id} to "${only}"? A near-term backlog card will implement it.`)) return false;
    await deps.request("POST", path, {});
    return true;
  }
  const listed = targets.length > 0 ? ` Options: ${targets.join(" | ")}.` : "";
  const option = deps.prompt(`Swap ${d.id} ("${d.choice}") to which option?${listed}`)?.trim();
  if (!option) return false;
  await deps.request("POST", path, { option });
  return true;
}
