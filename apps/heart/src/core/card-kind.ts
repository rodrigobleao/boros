import type { Card } from "@boros/shared";

export type HeartKind = NonNullable<Card["heartKind"]>;

const LEGACY: Record<HeartKind, RegExp> = {
  rescue: /^RESCUE-\d+$/,
  adopt: /^ADOPT-\d+$/,
  lessons: /^LESSONS-\d+$/,
};

/**
 * Which of the heart's own cards this is, or null for a card a fang runs. Cards made before ADR 0035 tell it by their
 * old id (`RESCUE-N`, `ADOPT-N`, `LESSONS-N`).
 */
export function heartKind(card: Pick<Card, "id" | "alias" | "heartKind">): HeartKind | null {
  if (card.heartKind) return card.heartKind;
  const old = card.alias ?? card.id;
  for (const kind of Object.keys(LEGACY) as HeartKind[]) if (LEGACY[kind].test(old)) return kind;
  return null;
}
