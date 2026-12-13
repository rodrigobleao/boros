import { z } from "zod";

/** `github`: how boros keeps its card cache in step with GitHub (the tick itself never calls GitHub). */
export const githubSection = z.object({
  /**
   * Seconds between two reconciles of a project's cards with GitHub; a longer `x-poll-interval` from GitHub wins.
   * 0 reconciles every time cards are read (tests).
   */
  reconcileSeconds: z.number().min(0),
  /**
   * The heart's one GitHub client (ADR 0067) sends one request at a time: least milliseconds between two writes
   * (GitHub asks for one second between mutating requests).
   */
  writeSpacingMs: z.number().int().min(0).max(60_000).default(1_000),
  /** Times one request is sent again after a rate-limit answer (it waits `retry-after` first). */
  rateLimitRetries: z.number().int().min(0).max(10).default(3),
  /** Requests of a rate budget kept for writes: below it, reads fail at once until the budget resets. */
  readReserve: z.number().int().min(0).max(5_000).default(100),
  /**
   * Hours after GitHub became unreachable during which new cards still start from the card cache (boros#695): past
   * them the cached priorities are too old to trust, and only the cards already under way continue.
   */
  offlineStartHours: z.number().min(0).max(168).default(4),
});
