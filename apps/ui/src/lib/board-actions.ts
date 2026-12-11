/** The requests behind the board's optimistic changes: what each sends and how the heart's answer reads. */
import { BiteAnswer, type Card } from "@boros/shared";
import { biteNotice } from "./bite";
import type { OptimisticBoard } from "./board-optimistic";
import { checkEdit, type EditForm, saveCardEdit } from "./card-edit";
import type { PendingAction } from "./hooks";
import { retryCard } from "./retry";

export interface BoardDeps {
  board: OptimisticBoard;
  request: (method: string, path: string, body?: unknown) => Promise<unknown>;
  /** Reload a project's cards. */
  refresh: (project: string) => Promise<void>;
}

function property(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[name] : undefined;
}

export function biteCard(deps: BoardDeps, project: string, cardId: string): Promise<void> {
  return deps.board.run(project, cardId, { kind: "bite" }, async () => {
    const answer = await deps.request("POST", "/api/command", { project, command: "bite", arg: cardId });
    // What the bite did (FIX-69): started, refused, or deferred into the heart's start queue.
    const bite = BiteAnswer.safeParse(property(answer, "bite"));
    if (bite.success) {
      switch (bite.data.outcome) {
        case "refused":
          return { kind: "refused", reason: bite.data.text };
        case "deferred":
          await deps.refresh(project);
          return { kind: "deferred", reason: bite.data.text };
        case "started":
          await deps.refresh(project);
          return { kind: "sent" };
      }
    }
    // A heart without the bite's outcome only replies in words.
    const reply = property(answer, "reply");
    if (typeof reply !== "string") return { kind: "refused", reason: "the heart did not answer the bite" };
    const refusal = biteNotice(reply);
    if (refusal !== null) return { kind: "refused", reason: refusal };
    await deps.refresh(project);
    return { kind: "sent" };
  });
}

export function approveMerge(deps: BoardDeps, project: string, cardId: string): Promise<void> {
  return deps.board.run(project, cardId, { kind: "approve" }, async () => {
    // A card id can hold "#" (boros#12), which would cut the path short.
    const route = `/api/cards/${encodeURIComponent(project)}/${encodeURIComponent(cardId)}`;
    const answer = await deps.request("POST", `${route}/approve`);
    if (property(answer, "ok") !== true)
      return { kind: "refused", reason: "the heart is not waiting to merge this card" };
    await deps.refresh(project);
    return { kind: "accepted" };
  });
}

/** Ask the user, then retry the blocked card; nothing changes when they cancel. */
export async function retryBlocked(
  deps: BoardDeps,
  project: string,
  cardId: string,
  confirm: (question: string) => boolean,
): Promise<void> {
  await retryCard(project, cardId, {
    confirm,
    request: (method, path) =>
      deps.board.run(project, cardId, { kind: "retry" }, async () => {
        await deps.request(method, path);
        await deps.refresh(project);
        return { kind: "sent" };
      }),
  });
}

/** Save a card's edit; `card` is the card the form started from. */
export async function saveEdit(deps: BoardDeps, project: string, card: Card, form: EditForm): Promise<void> {
  const { changes } = checkEdit(card, form);
  if (Object.keys(changes).length === 0) return;
  await deps.board.run(project, card.id, { kind: "edit", changes }, async () => {
    await saveCardEdit(project, card, form, deps.request);
    await deps.refresh(project);
    return { kind: "confirmed" };
  });
}

const PREVIEWED: Record<string, "promote" | "retry" | "cancel"> = {
  promote_card: "promote",
  retry_card: "retry",
  cancel_card: "cancel",
};

/**
 * Confirm a head's action. Promoting, retrying and cancelling a card show on the board at once. Rejects with the
 * request's error, which the board reports too.
 */
export async function confirmHeadAction(
  deps: BoardDeps,
  pending: Pick<PendingAction, "id" | "project" | "action">,
): Promise<void> {
  const send = () => deps.request("POST", `/api/actions/${pending.id}/approve`);
  const kind = PREVIEWED[pending.action.action];
  const cardId = property(pending.action, "card");
  const { project } = pending;
  if (!kind || !project || typeof cardId !== "string") {
    await send();
    return;
  }
  let failure: { error: unknown } | undefined;
  await deps.board.run(project, cardId, { kind }, async () => {
    try {
      await send();
    } catch (error) {
      failure = { error };
      throw error;
    }
    await deps.refresh(project);
    return { kind: "sent" };
  });
  if (failure) throw failure.error;
}
