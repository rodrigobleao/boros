/**
 * How many scheduling rounds each Ready card has waited for a write scope, and why (FIX-87). A round is one tick of
 * the heart that planned the project's batch; a card that starts, or no longer waits for a scope, starts over at 0.
 * In memory: after a restart every card starts over, which only delays the aging by two rounds.
 */
export class ScopeWaits {
  private readonly rounds = new Map<string, number>();
  private readonly reasons = new Map<string, string>();

  /** Record one round of a project: `waiting` are the cards that waited for a write scope in it, with why. */
  round(project: string, waiting: ReadonlyMap<string, string>): void {
    const prefix = `${project}/`;
    for (const key of [...this.rounds.keys()])
      if (key.startsWith(prefix) && !waiting.has(key.slice(prefix.length))) {
        this.rounds.delete(key);
        this.reasons.delete(key);
      }
    for (const [id, why] of waiting) {
      const key = `${prefix}${id}`;
      this.rounds.set(key, (this.rounds.get(key) ?? 0) + 1);
      this.reasons.set(key, why);
    }
  }

  /** Rounds each card of the project has waited, by card id. */
  waited(project: string): Map<string, number> {
    const prefix = `${project}/`;
    const out = new Map<string, number>();
    for (const [key, n] of this.rounds) if (key.startsWith(prefix)) out.set(key.slice(prefix.length), n);
    return out;
  }

  /** Why a card waits for a write scope, with the rounds it waited; null when it does not. */
  reason(project: string, card: string): string | null {
    const key = `${project}/${card}`;
    const why = this.reasons.get(key);
    if (!why) return null;
    const n = this.rounds.get(key) ?? 0;
    return `${why} (waited ${n} round${n === 1 ? "" : "s"})`;
  }

  /** A card started or left the queue: it waits no more. */
  forget(project: string, card: string): void {
    this.rounds.delete(`${project}/${card}`);
    this.reasons.delete(`${project}/${card}`);
  }
}
