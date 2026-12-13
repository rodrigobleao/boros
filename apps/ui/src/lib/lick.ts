import { type Card, displayCardRef, OpenCardChatResponse } from "@boros/shared";

export interface LickDeps {
  request: (method: string, path: string, body?: unknown) => Promise<unknown>;
  /** Show the card's chat. */
  openChat: (sessionId: string) => Promise<void>;
}

/**
 * Open the card's chat (ADR 0027): the open one if the card has it, else a new chat titled "<ID> · <title>" that the
 * heart starts with `message`. A card's chat that already exists is not told the message again, unless `repeat`.
 */
async function openCardChat(
  project: string,
  cardId: string,
  message: string,
  repeat: boolean,
  deps: LickDeps,
): Promise<void> {
  const chat = OpenCardChatResponse.parse(
    await deps.request(
      "POST",
      `/api/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/chat`,
      {
        message,
      },
    ),
  );
  if (!chat.created && repeat)
    await deps.request("POST", "/api/chat", { sessionId: chat.session.id, text: message });
  await deps.openChat(chat.session.id);
}

/** Interview the user about a backlog card in the card's own chat. */
export function lickCard(
  project: string,
  card: Pick<Card, "id" | "title">,
  deps: LickDeps,
  singleRepo = false,
): Promise<void> {
  // The message names the card as the project shows it: `#12`, or `repo#12` (boros#265).
  return openCardChat(
    project,
    card.id,
    `lick ${displayCardRef(card.id, singleRepo)}: ${card.title}`,
    false,
    deps,
  );
}

/** Ask the card's chat for the changes the edit form does not make: acceptance criteria, write scope, dependencies. */
export function askHeadToEdit(project: string, cardId: string, deps: LickDeps): Promise<void> {
  return openCardChat(project, cardId, `edit ${cardId}`, true, deps);
}
