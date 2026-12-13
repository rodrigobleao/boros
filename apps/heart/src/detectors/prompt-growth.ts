import type { Detector, DetectorInput, Settings, Signal } from "@boros/shared";

/** How growth is judged: `pct` over the average of the `days` before the last `recentHours`. */
export type GrowthLimits = Settings["detectors"]["promptGrowth"];

/** A role whose recent fixed prefix grew past the threshold over its baseline. */
export interface PromptGrowth {
  role: string;
  recentTokens: number;
  baselineTokens: number;
  /** Growth in percent. */
  pct: number;
  recentSessions: number;
  baselineSessions: number;
}

/** What the prompt-growth detector reads and does, from the heart. */
export interface PromptGrowthDeps {
  limits: () => GrowthLimits;
  /** Roles whose fixed prefix grew past the limits now (PromptSizes.growth). */
  growth: (limits: GrowthLimits) => PromptGrowth[];
  /** The roles already told, kept across restarts, and how to change them. */
  raised: () => string[];
  setRaised: (roles: string[]) => void;
  /** Tell the growth: one heart.problem per role and episode. */
  problem: (title: string, body: string) => void;
}

/** The growth is read at most this often: sessions start minutes apart, and the read spans days of rows. */
const EVERY_MS = 10 * 60_000;

/**
 * A role's fixed prompt prefix grows (HEART-179): the parts the heart controls average more than the threshold over
 * the role's sessions of the days before. Each role is told once per episode, across restarts: it is told again only
 * after its growth stopped holding.
 */
export function promptGrowthDetector<I extends DetectorInput>(d: PromptGrowthDeps): Detector<I> {
  let readAt = Number.NEGATIVE_INFINITY;
  let last: PromptGrowth[] = [];
  const current = (now: Date): PromptGrowth[] => {
    if (now.getTime() - readAt >= EVERY_MS) {
      last = d.growth(d.limits());
      readAt = now.getTime();
    }
    return last;
  };
  return {
    name: "prompt-growth",
    detect: (input) => {
      const growing = current(input.now);
      const told = new Set(d.raised());
      for (const g of growing) {
        if (told.has(g.role)) continue;
        d.problem(
          `The fixed prompt of ${g.role} sessions grew ${g.pct}%`,
          `${g.role} sessions start with ~${g.recentTokens} tokens of fixed prompt (${g.recentSessions} session(s) of the last ${d.limits().recentHours} h) against ~${g.baselineTokens} over the ${d.limits().days} days before (${g.baselineSessions} session(s)); the limit is ${d.limits().pct}%. inspect_prompt_sizes shows its heaviest parts.`,
        );
      }
      const roles = growing.map((g) => g.role).sort();
      if (roles.join("\n") !== [...told].sort().join("\n")) d.setRaised(roles);
      return growing.map(
        (g): Signal<I> => ({
          detector: "prompt-growth",
          key: g.role,
          project: "",
          card: null,
          severity: "warning",
          summary: `the fixed prompt of ${g.role} sessions grew ${g.pct}% (~${g.baselineTokens} → ~${g.recentTokens} tokens)`,
          evidence: {
            events: [],
            facts: {
              role: g.role,
              pct: g.pct,
              recentTokens: g.recentTokens,
              baselineTokens: g.baselineTokens,
            },
          },
          quiet: (later) => !current(later.now).some((x) => x.role === g.role),
        }),
      );
    },
  };
}
