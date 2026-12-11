import {
  type BacklogLane,
  type Card,
  CardPriority,
  CardRank,
  cardPriority,
  EditCardRequest,
} from "@boros/shared";

type EditField = keyof EditCardRequest;

export const LANE_LABEL: Record<BacklogLane, string> = { "near-term": "Near-term", "long-term": "Long-term" };

export const PRIORITY_LABEL: Record<CardPriority, string> = {
  critical: "Critical",
  high: "High",
  normal: "Normal",
  low: "Low",
};

/** The priority levels, most urgent first, as the select lists them. */
export const PRIORITY_OPTIONS: readonly CardPriority[] = CardPriority.options;

/** What the form holds. */
export interface EditForm {
  title: string;
  description: string;
  lane: BacklogLane;
  priority: CardPriority;
  /** The rank as typed: empty for no rank. */
  rank: string;
}

export function isEditable(card: Pick<Card, "status">): boolean {
  return card.status === "backlog" || card.status === "ready";
}

/** The fields the form of an editable card shows. */
export function editFields(card: Pick<Card, "status">): EditField[] {
  return card.status === "backlog"
    ? ["title", "description", "lane", "priority", "rank"]
    : ["title", "description", "priority", "rank"];
}

export function editForm(card: Card): EditForm {
  return {
    title: card.title,
    description: card.description ?? "",
    lane: card.backlog ?? "near-term",
    priority: cardPriority(card),
    rank: card.rank ? String(card.rank) : "",
  };
}

/** The fields that differ from the card the form started from, and what keeps them from being saved. */
export function checkEdit(card: Card, form: EditForm): { changes: EditCardRequest; problems: string[] } {
  const before = editForm(card);
  const changes: EditCardRequest = {};
  const problems: string[] = [];
  const fields = editFields(card);

  const text = (field: "title" | "description", label: string) => {
    const value = form[field].trim();
    if (value === before[field].trim()) return;
    if (!value) {
      problems.push(`${label} cannot be empty.`);
      return;
    }
    const parsed = EditCardRequest.shape[field].safeParse(value);
    if (parsed.success) changes[field] = value;
    else problems.push(`${label}: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
  };
  text("title", "Title");
  text("description", "Description");

  if (fields.includes("lane") && form.lane !== before.lane) changes.lane = form.lane;
  if (fields.includes("priority") && form.priority !== before.priority) changes.priority = form.priority;
  if (fields.includes("rank")) {
    const rank = readRank(form.rank);
    if (rank === undefined) problems.push("Rank must be a whole number from 1, or empty for no rank.");
    else if (rank !== readRank(before.rank)) changes.rank = rank;
  }

  return { changes, problems };
}

/** A typed rank: null when empty, undefined when it is not a whole number from 1. */
function readRank(text: string): CardRank | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (!/^\d+$/.test(trimmed)) return undefined;
  const parsed = CardRank.safeParse(Number(trimmed));
  return parsed.success ? parsed.data : undefined;
}

/**
 * Send the changed fields to the heart; nothing is sent when nothing changed. Rejects without calling the heart on
 * invalid input, and with the heart's error when it refuses the edit.
 */
export async function saveCardEdit(
  project: string,
  card: Card,
  form: EditForm,
  request: (method: string, path: string, body?: unknown) => Promise<unknown>,
): Promise<void> {
  const { changes, problems } = checkEdit(card, form);
  if (problems.length > 0) throw new Error(problems.join(" "));
  if (Object.keys(changes).length === 0) return;
  await request("POST", `/api/cards/${project}/${card.id}/edit`, changes);
}
