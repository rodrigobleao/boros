export interface AlwaysFeastingInput {
  now: Date;
  /** A start time computed earlier and still fresh (recomputed every `recomputeMinutes`). */
  fixedStartAt?: Date;
  enabled: boolean;
  todayWeAreFeasting: boolean;
  lastUserActivity: Date | null;
  /** Session window: percent used (0..100) and reset time. Null when the runtime does not expose it. */
  windowUsedPct: number | null;
  windowResetsAt: Date | null;
  weeklyUsedPct: number | null;
  /** Measured window-percent consumed per agent-hour, one entry per finished card. */
  burnSamples: number[];
  /** How many agents could run right now (adaptive parallelism). */
  expectedAgents: number;
  safetyMarginMinutes: number;
  idleMinutes: number;
  minSamples: number;
  coldStartHours: number;
  weeklyReserve: number; // 0..1
  stopAtUsage: number; // 0..1
}

export interface AlwaysFeastingPlan {
  shouldRun: boolean;
  startAt: Date | null;
  /** Window percent expected to be left unused when the window resets. */
  expectedLeftoverPct: number | null;
  reason: string;
}

const HOUR = 3_600_000;

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

/**
 * When should Always Feasting start so that the window's remaining quota is used up one safety margin
 * before the reset (decision 29)?   start = reset − margin − remaining ÷ (burn per agent-hour × agents)
 */
export function planAlwaysFeasting(i: AlwaysFeastingInput): AlwaysFeastingPlan {
  const no = (reason: string, startAt: Date | null = null): AlwaysFeastingPlan => ({
    shouldRun: false,
    startAt,
    expectedLeftoverPct: null,
    reason,
  });

  if (!i.enabled) return no("disabled");
  if (i.windowUsedPct === null || i.windowResetsAt === null) return no("usage unknown: cannot plan safely");
  if (i.weeklyUsedPct !== null && i.weeklyUsedPct >= (1 - i.weeklyReserve) * 100) {
    return no(`weekly reserve reached (${Math.round(i.weeklyUsedPct)}% used)`);
  }
  const remaining = i.stopAtUsage * 100 - i.windowUsedPct;
  if (remaining <= 0) return no("window already at the stop threshold");
  if (i.expectedAgents <= 0) return no("no card can start");

  const deadline = new Date(i.windowResetsAt.getTime() - i.safetyMarginMinutes * 60_000);
  const calibrated = i.burnSamples.length >= i.minSamples;
  const startAt =
    i.fixedStartAt ??
    (calibrated
      ? new Date(deadline.getTime() - (remaining / (median(i.burnSamples) * i.expectedAgents)) * HOUR)
      : new Date(deadline.getTime() - i.coldStartHours * HOUR));

  if (i.now < startAt)
    return no(calibrated ? "waiting for the start time" : "waiting (cold start estimate)", startAt);
  if (i.now >= deadline) return no("inside the safety margin before reset", startAt);

  const idle =
    i.todayWeAreFeasting ||
    i.lastUserActivity === null ||
    i.now.getTime() - i.lastUserActivity.getTime() >= i.idleMinutes * 60_000;
  if (!idle) return no("you are active", startAt);

  let leftover: number | null = null;
  if (calibrated) {
    const canBurn =
      median(i.burnSamples) * i.expectedAgents * ((deadline.getTime() - i.now.getTime()) / HOUR);
    leftover = Math.max(0, remaining - canBurn);
  }
  return {
    shouldRun: true,
    startAt,
    expectedLeftoverPct: leftover,
    reason: leftover && leftover > 0 ? `running; ~${Math.round(leftover)}% will be left` : "running",
  };
}
