import type { Db } from "../db/database";

/** Consecutive denials on one card that switch its strategy. */
export const DENIAL_STREAK = 3;
/** Denials among a card's last DENIAL_WINDOW judged questions that switch its strategy. */
export const DENIAL_LIMIT = 10;
export const DENIAL_WINDOW = 50;

/** How a card's questions are handled: by the judge, then a research session, then a split proposal. */
export type Strategy = "judge" | "research" | "split";

const NEXT: Record<Strategy, Exclude<Strategy, "judge">> = {
  judge: "research",
  research: "split",
  split: "split",
};

/** Judge denials of write-scope widenings on one card after which the next widening waits for the user's tap. */
export const SCOPE_DENIALS = 3;

const scopeDenialsKey = (project: string, card: string) => `judge.scope-denials:${project}/${card}`;
const outcomesKey = (project: string, card: string) => `judge.outcomes:${project}/${card}`;
const strategyKey = (project: string, card: string) => `judge.strategy:${project}/${card}`;

function parseOutcomes(raw: string | null): boolean[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((v): v is boolean => typeof v === "boolean") : [];
  } catch {
    return [];
  }
}

/**
 * The judge's denials per card, kept in the heart's database so a retried card keeps its history. A card denied too
 * often never waits idle: it switches strategy instead (research session, then a split proposal).
 */
export class DenialTracker {
  constructor(private readonly db: Pick<Db, "kvGet" | "kvSet">) {}

  strategy(project: string, card: string): Strategy {
    const s = this.db.kvGet(strategyKey(project, card));
    return s === "research" || s === "split" ? s : "judge";
  }

  /** Denials among the card's judged questions since its last switch, oldest first. */
  outcomes(project: string, card: string): boolean[] {
    return parseOutcomes(this.db.kvGet(outcomesKey(project, card)));
  }

  /**
   * Record one judged question of a card. Resolves with the strategy the card switches to now, or null. A switch
   * starts a new count.
   */
  record(project: string, card: string, denied: boolean): Exclude<Strategy, "judge"> | null {
    const outcomes = [...this.outcomes(project, card), denied].slice(-DENIAL_WINDOW);
    let streak = 0;
    for (let i = outcomes.length - 1; i >= 0 && outcomes[i]; i--) streak++;
    const total = outcomes.filter(Boolean).length;
    if (denied && (streak >= DENIAL_STREAK || total >= DENIAL_LIMIT)) {
      const next = NEXT[this.strategy(project, card)];
      this.db.kvSet(strategyKey(project, card), next);
      this.db.kvSet(outcomesKey(project, card), "[]");
      return next;
    }
    this.db.kvSet(outcomesKey(project, card), JSON.stringify(outcomes));
    return null;
  }

  /** How many widenings of the card's write scope the judge denied. */
  scopeDenials(project: string, card: string): number {
    const n = Number(this.db.kvGet(scopeDenialsKey(project, card)) ?? 0);
    return Number.isInteger(n) && n > 0 ? n : 0;
  }

  /** Record one denied widening of the card's write scope; resolves with the card's count. */
  recordScopeDenial(project: string, card: string): number {
    const n = this.scopeDenials(project, card) + 1;
    this.db.kvSet(scopeDenialsKey(project, card), String(n));
    return n;
  }
}
