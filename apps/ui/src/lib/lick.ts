import { type Card, SessionInfo } from "@boros/shared";

export interface LickDeps {
  request: (method: string, path: string, body?: unknown) => Promise<unknown>;
  openChat: () => Promise<void>;
}

const HeadSession = SessionInfo.pick({ id: true });

/**
 * Ask the project's head to interview the user about a backlog card, then open its chat. Rejects without leaving the
 * board when the head cannot be reached or the message cannot be sent.
 */
export async function lickCard(
  project: string,
  card: Pick<Card, "id" | "title">,
  deps: LickDeps,
): Promise<void> {
  const head = HeadSession.parse(await deps.request("POST", "/api/head", { project }));
  await deps.request("POST", "/api/chat", { sessionId: head.id, text: `lick ${card.id}: ${card.title}` });
  await deps.openChat();
}
