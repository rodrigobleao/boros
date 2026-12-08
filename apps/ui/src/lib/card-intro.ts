import type { Card, SessionInfo } from "@boros/shared";

/** The card a chat is about: a fang's or reviewer's, or an interview chat's. */
export function introCardId(session: SessionInfo | undefined): string | null {
  return session?.cardId ?? session?.chat?.cardId ?? null;
}

/** About what a phone fits across, and how much of a card it shows before 'show more'. */
const PHONE_COLUMNS = 40;
const PHONE_LINES = 5;

/** Whether a phone cuts the card's text short. Estimated from the text, so it needs no measuring. */
export function isLongIntro(card: Pick<Card, "description" | "acceptance">): boolean {
  const lines = [...(card.description ?? "").split("\n"), ...card.acceptance].reduce(
    (total, line) => total + Math.max(1, Math.ceil(line.length / PHONE_COLUMNS)),
    0,
  );
  return lines > PHONE_LINES;
}
