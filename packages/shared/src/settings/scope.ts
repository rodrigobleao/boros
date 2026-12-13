import { z } from "zod";

/**
 * `scope`: widening a card's write scope. A path inside the repository that matches no protected pattern and no
 * running card's write scope is granted at once; anything else is decided by the judge.
 */
export const scopeSection = z.object({
  /** Glob patterns (repository-relative) no fang adds to its write scope without the judge. */
  protected: z.array(z.string().trim().min(1)),
  /** project slug -> protected patterns added for that project. */
  projects: z.record(z.string(), z.array(z.string().trim().min(1))),
});
