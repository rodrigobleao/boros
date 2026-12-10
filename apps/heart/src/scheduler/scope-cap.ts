/**
 * The write scope cap (HEART-114): a Ready card writes at most `scheduler.scopeCap` scope entries. A wider card
 * holds files other cards wait for, so the head may not create or promote one, and the heart splits one that is
 * Ready (pipeline/replan.ts) before it starts.
 */

/** How many entries a write scope holds, each counted once (a glob is one entry). */
export function scopeSize(writeScope: readonly string[]): number {
  return new Set(writeScope).size;
}

/** Whether a write scope is above the cap. */
export function overCap(writeScope: readonly string[], cap: number): boolean {
  return scopeSize(writeScope) > cap;
}

/** Why a card above the cap is refused: names the card, its count and the cap. */
export function capReason(card: { id: string; writeScope: readonly string[] }, cap: number): string {
  return `${card.id}'s write scope has ${scopeSize(card.writeScope)} entries, above scheduler.scopeCap (${cap}): split it into cards of at most ${cap} entries each, chained by dependsOn`;
}

/**
 * The reason to refuse cards a head creates or promotes, or null when every one is within the cap. Backlog cards
 * (no write scope yet) are never above it.
 */
export function refuseOverCap(
  cards: ReadonlyArray<{ id: string; writeScope?: readonly string[] }>,
  cap: number,
): string | null {
  const over = cards.flatMap((c) =>
    c.writeScope && overCap(c.writeScope, cap)
      ? [capReason({ id: c.id, writeScope: c.writeScope }, cap)]
      : [],
  );
  return over.length > 0 ? `${over.join("; ")}.` : null;
}
