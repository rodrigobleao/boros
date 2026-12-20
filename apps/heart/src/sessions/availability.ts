import type { Db } from "../db/database";
import type { AvailabilityCause } from "../runtimes/types";

/**
 * Runtime errors that say the AI could not do the work at all, for adapters that do not flag it themselves. Only
 * an adapter error or a short error result is read: a long one is the agent's own output, which may quote anything.
 */
const PATTERNS: Array<[AvailabilityCause, RegExp]> = [
  [
    "context_overflow",
    /prompt is too long|context[ _](window|length)[ _](exceeded|overflow)|context_length_exceeded|maximum context length|input is too long for/i,
  ],
  [
    "auth",
    /invalid api key|authentication[ _](failed|error)|\bunauthori[sz]ed\b|\b401\b|not logged in|please run \/login|token (has )?expired/i,
  ],
  [
    "unreachable",
    /\bECONNREFUSED\b|\bENOTFOUND\b|\bEAI_AGAIN\b|spawn \S+ ENOENT|command not found|is not installed|connection (refused|error)|\b(502|503|529)\b|overloaded/i,
  ],
];

/** The longest error result read for an availability cause. */
const MAX_SHORT_ERROR = 500;

export function availabilityCause(text: string): AvailabilityCause | null {
  if (text.length > MAX_SHORT_ERROR) return null;
  return PATTERNS.find(([, re]) => re.test(text))?.[0] ?? null;
}

/** What the heart knows of an availability failure: why, and until when the provider says it lasts. */
export interface Unavailable {
  cause: AvailabilityCause;
  resetsAt: string | null;
  /** The runtime's own words for the failure (its stderr), when it gave them. */
  detail?: string;
}

const KEY = "ai-cooldown:";

/**
 * AIs of the list resting after an availability failure, until their reset time (ADR 0031). Kept in the state
 * database: a restart does not send work back to an AI that is still out.
 */
export class Cooldowns {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date,
  ) {}

  /** When the entry may work again; null when it is not resting. */
  until(id: string): Date | null {
    const value = this.db.kvGet(`${KEY}${id}`);
    if (!value) return null;
    const until = new Date(value);
    return Number.isFinite(until.getTime()) && until.getTime() > this.now().getTime() ? until : null;
  }

  cooling(id: string): boolean {
    return this.until(id) !== null;
  }

  rest(id: string, until: Date): void {
    this.db.kvSet(`${KEY}${id}`, until.toISOString());
  }
}
