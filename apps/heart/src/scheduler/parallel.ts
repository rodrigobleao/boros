export interface LoadSignals {
  cpu: number; // 0..1, recent average
  memory: number; // 0..1
  rateLimitedRecently: boolean;
  mergeQueue: number;
  /** The least free space, in GB, on the volumes cards write to (worktrees, temp folders); absent or null: unknown. */
  freeDiskGb?: number | null;
}

export interface ParallelLimits {
  maxAgents: number;
  cpuLimit: number;
  memoryLimit: number;
  maxMergeQueue: number;
  /** Under this many free GB, no new card starts (principle 7: the heart protects the disk). */
  minFreeDiskGb?: number;
}

export interface ParallelDecision {
  /** How many agents may run in total right now. */
  allowed: number;
  limitedBy: string | null;
}

/**
 * Adaptive parallelism (decision 21). Logical safety (independent cards) decides how many *could* run;
 * the machine, the provider and the merge queue decide how many *should*. Never more than the safety ceiling.
 * Pressure never kills running agents: it only stops new ones from starting (allowed may equal running).
 *
 * With `resuming`, the decision is for cards a restart interrupted, which is running work rather than new work: a full
 * merge queue does not hold them, since the queue's entries are often those very cards, and only resuming them lets
 * the queue drain (FIX-247). Every other limit still holds.
 */
export function decideParallelism(
  running: number,
  startable: number,
  s: LoadSignals,
  l: ParallelLimits,
  opts: { resuming?: boolean } = {},
): ParallelDecision {
  const logical = Math.min(l.maxAgents, running + startable);
  const reasons: string[] = [];
  let allowed = logical;

  if (s.cpu >= l.cpuLimit) {
    allowed = Math.min(allowed, running);
    reasons.push(`CPU ${Math.round(s.cpu * 100)}%`);
  }
  if (s.memory >= l.memoryLimit) {
    allowed = Math.min(allowed, running);
    reasons.push(`memory ${Math.round(s.memory * 100)}%`);
  }
  if (s.rateLimitedRecently) {
    allowed = Math.min(allowed, Math.max(1, Math.floor(running / 2)));
    reasons.push("provider rate limit");
  }
  if (!opts.resuming && s.mergeQueue >= l.maxMergeQueue) {
    allowed = Math.min(allowed, running);
    reasons.push(`merge queue ${s.mergeQueue}`);
  }
  const disk = diskLimit(s.freeDiskGb, l.minFreeDiskGb);
  if (disk) {
    allowed = Math.min(allowed, running);
    reasons.push(disk);
  }
  if (reasons.length === 0 && logical === l.maxAgents && running + startable > l.maxAgents) {
    reasons.push(`safety ceiling ${l.maxAgents}`);
  }
  return { allowed: Math.max(0, allowed), limitedBy: reasons.length > 0 ? reasons.join(", ") : null };
}

/** Why no new card starts while the disk is low, as the status, the Feast and the digest show it; null when it is not. */
export function diskLimit(freeGb: number | null | undefined, minGb: number | undefined): string | null {
  if (freeGb === undefined || freeGb === null || minGb === undefined || freeGb >= minGb) return null;
  return `disk ${freeGb.toFixed(1)} GB free, under ${minGb} GB`;
}
