import { z } from "zod";

/** `evals`: the eval suite of golden cases (ADR 0034). */
export const evalsSection = z.object({
  /** The private repository of eval cases; no agent session may read or write it. */
  dir: z.string().trim().min(1),
  /** How many times each case runs in a suite (pass@1 and pass^k). */
  k: z.number().int().min(1).max(10),
  /** The project's checks, run in the attempt's worktree by `sh -c` (a case may set its own). */
  checks: z.string().trim().min(1),
});
