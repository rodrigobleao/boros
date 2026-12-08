/** The board with nothing on it, and the way from it to the head chat with a new card started. */

/** What the head chat's address may ask its composer to start with. */
export interface ChatSearch {
  compose?: "card";
}

const STARTER: Record<NonNullable<ChatSearch["compose"]>, string> = { card: "Create a new card: " };

export function parseChatSearch(raw: Record<string, unknown>): ChatSearch {
  return raw.compose === "card" ? { compose: "card" } : {};
}

export function starterText(search: ChatSearch): string | undefined {
  return search.compose && STARTER[search.compose];
}

/** Where 'Create new card' goes: the project's head chat. */
export function createCardTarget(project: string): {
  to: "/p/$project";
  params: { project: string };
  search: ChatSearch;
} {
  return { to: "/p/$project", params: { project }, search: { compose: "card" } };
}
