import { type Card, SessionInfo } from "@boros/shared";

export interface LickDeps {
  request: (method: string, path: string, body?: unknown) => Promise<unknown>;
  openChat: () => Promise<void>;
}

const HeadSession = SessionInfo.pick({ id: true });

/**
 * Send a message to the project's head, then open its chat. Rejects without leaving the board when the head cannot be
 * reached or the message cannot be sent.
 */
async function tellHead(project: string, text: string, deps: LickDeps): Promise<void> {
  const head = HeadSession.parse(await deps.request("POST", "/api/head", { project }));
  await deps.request("POST", "/api/chat", { sessionId: head.id, text });
  await deps.openChat();
}

/** Ask the head to interview the user about a backlog card. */
export function lickCard(project: string, card: Pick<Card, "id" | "title">, deps: LickDeps): Promise<void> {
  return tellHead(project, `lick ${card.id}: ${card.title}`, deps);
}

/** Ask the head for the changes the edit form does not make: acceptance criteria, write scope, dependencies. */
export function askHeadToEdit(project: string, cardId: string, deps: LickDeps): Promise<void> {
  return tellHead(project, `edit ${cardId}`, deps);
}
