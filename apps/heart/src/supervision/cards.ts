import type { AttemptState, CardAttempt, SessionInfo } from "@boros/shared";

/**
 * Which state speaks for a card when several of its sessions are supervised at once (a fang between turns while a
 * reviewer runs): a stall first, since it is what the user may need to see; then an agent at work; a session that
 * only waits for the heart or the user last. Lower ranks first.
 */
const RANK: Record<AttemptState, number> = {
  stalled: 0,
  "running-tool": 1,
  "waiting-model": 2,
  working: 3,
  "waiting-network": 4,
  "waiting-quota": 5,
  "waiting-user": 6,
};

/**
 * The attempt state of each card that has a live supervised session (HEART-124), for the board and the card modal.
 * `sessions` are newest first (as SessionManager.list returns them): between two sessions in states of the same
 * rank, the newest speaks for the card. Ended sessions and sessions with no attempt are left out.
 */
export function cardAttempts(
  sessions: readonly SessionInfo[],
  stateOf: (sessionId: string) => AttemptState | null,
): CardAttempt[] {
  const byCard = new Map<string, CardAttempt>();
  for (const s of sessions) {
    if (s.cardId === null || s.state === "ended") continue;
    const state = stateOf(s.id);
    if (state === null) continue;
    const held = byCard.get(s.cardId);
    if (held && RANK[held.state] <= RANK[state]) continue;
    byCard.set(s.cardId, { cardId: s.cardId, state, sessionId: s.id, kind: s.kind });
  }
  return [...byCard.values()];
}
