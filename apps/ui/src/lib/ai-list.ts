import type {
  AddableRuntime,
  AiChain,
  AiEntry,
  AiHealth,
  AiPreview,
  AiQuotaWindow,
  AuthKind,
  Risk,
  Role,
} from "@boros/shared";
import { ACTION_LABELS, newEntry } from "./models";

/** Move the entry at `from` so it ends up at `to` (a drag and drop); out-of-range indexes change nothing. */
export function reorder(list: AiEntry[], from: number, to: number): AiEntry[] {
  const entry = list[from];
  if (entry === undefined || from === to || to < 0 || to >= list.length) return list;
  const out = list.filter((_, i) => i !== from);
  out.splice(to, 0, entry);
  return out;
}

/** How an AI is paid for, in words that fit any vendor. */
export const AUTH_LABELS: Record<AuthKind, string> = {
  subscription: "Subscription",
  apiKey: "API key",
  local: "Local",
};

const timeFormat = (iso: string) => {
  const d = new Date(iso);
  return Number.isFinite(d.getTime())
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : iso;
};

/** The health of an AI as one short label; a rate-limited one says until when. */
export function healthLabel(h: AiHealth): string {
  switch (h.state) {
    case "ok":
      return "Available";
    case "rateLimited":
      return `Rate limited until ${timeFormat(h.until)}`;
    case "unreachable":
      return "Unreachable";
    case "notInstalled":
      return "Not installed";
  }
}

/** Theme token class of the health label. */
export function healthTone(h: AiHealth): string {
  return h.state === "ok" ? "text-success" : h.state === "rateLimited" ? "text-warning" : "text-danger";
}

/** One quota window as "<name> 40% used"; "unknown" when the runtime does not say. */
export function quotaLabel(name: "Session" | "Weekly", w: AiQuotaWindow): string {
  return w.usedPct === null ? `${name} unknown` : `${name} ${Math.round(w.usedPct)}% used`;
}

/** Why an entry cannot play a role, from the preview; null when it can. */
export function blockedReason(preview: AiPreview | undefined, id: string, role: Role): string | null {
  return preview?.blocked.find((b) => b.id === id && b.role === role)?.detail ?? null;
}

export interface WhoTakes {
  role: Role;
  risk: Risk;
  /** Ids of the first eligible AI and then its fallbacks; empty when nobody can take it. */
  first: string | null;
  fallbacks: string[];
}

/** The preview's chains as "who takes this" rows, in role then risk order. */
export function whoTakes(preview: AiPreview): WhoTakes[] {
  return preview.chains.map((c: AiChain) => ({
    role: c.role,
    risk: c.risk,
    first: c.chain[0] ?? null,
    fallbacks: c.chain.slice(1),
  }));
}

/** The warning shown before saving a list that leaves roles with no eligible AI; null when every role has one. */
export function saveWarning(preview: AiPreview): string | null {
  if (preview.uncovered.length === 0) return null;
  const lines = preview.uncovered.map((u) => `${ACTION_LABELS[u.role]} (${u.risks.join(", ")} risk)`);
  return `No AI can take: ${lines.join("; ")}. Save anyway?`;
}

export interface CommitDeps {
  preview: (ais: AiEntry[]) => Promise<AiPreview>;
  confirm: (message: string) => boolean;
  save: (ais: AiEntry[]) => Promise<void>;
}

/**
 * Save an edited list. A list that leaves a role with no eligible AI is saved only after the user confirms;
 * cancelling saves nothing. Returns whether the list was saved.
 */
export async function commitList(next: AiEntry[], d: CommitDeps): Promise<boolean> {
  const warning = saveWarning(await d.preview(next));
  if (warning !== null && !d.confirm(warning)) return false;
  await d.save(next);
  return true;
}

/** Add an AI at the end of the list; only an addable runtime and one of its models are accepted. */
export function addAi(
  list: AiEntry[],
  addable: AddableRuntime[],
  runtime: AddableRuntime["runtime"],
  model: string,
  runtimes: Parameters<typeof newEntry>[1],
): AiEntry[] {
  const choice = addable.find((a) => a.runtime === runtime);
  if (!choice?.models.includes(model)) return list;
  const entry = { ...newEntry(list, runtimes, runtime), model, authKind: choice.authKind };
  const taken = new Set(list.map((e) => e.id));
  let id = `${runtime}-${model}`.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
  for (let n = 2; taken.has(id); n++)
    id = `${runtime}-${model}-${n}`.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
  return [...list, { ...entry, id }];
}

/** The message that asks to confirm removing an AI. */
export const removeQuestion = (e: Pick<AiEntry, "id">) => `Remove ${e.id} from the AI list?`;
