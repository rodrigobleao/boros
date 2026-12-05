import { type BacklogLane, type Card, EditCardRequest } from "@boros/shared";

type EditField = keyof EditCardRequest;

export const LANE_LABEL: Record<BacklogLane, string> = { "near-term": "Near-term", "long-term": "Long-term" };

/** What the form holds; the token budget stays text until it is checked. */
export interface EditForm {
  title: string;
  description: string;
  lane: BacklogLane;
  tokenBudget: string;
  priorityCritical: boolean;
}

export function isEditable(card: Pick<Card, "status">): boolean {
  return card.status === "backlog" || card.status === "ready";
}

/** The fields the form of an editable card shows. */
export function editFields(card: Pick<Card, "status">): EditField[] {
  return card.status === "backlog"
    ? ["title", "description", "lane"]
    : ["title", "description", "tokenBudget", "priorityCritical"];
}

export function editForm(card: Card): EditForm {
  return {
    title: card.title,
    description: card.description ?? "",
    lane: card.backlog ?? "near-term",
    tokenBudget: String(card.tokenBudget),
    priorityCritical: card.priorityCritical,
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
  if (fields.includes("tokenBudget")) {
    const raw = form.tokenBudget.trim();
    const parsed = EditCardRequest.shape.tokenBudget.safeParse(/^\d+$/.test(raw) ? Number(raw) : Number.NaN);
    if (!parsed.success) problems.push("Token budget must be a positive integer.");
    else if (parsed.data !== card.tokenBudget) changes.tokenBudget = parsed.data;
  }
  if (fields.includes("priorityCritical") && form.priorityCritical !== before.priorityCritical)
    changes.priorityCritical = form.priorityCritical;

  return { changes, problems };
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
