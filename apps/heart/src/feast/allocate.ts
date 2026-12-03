export interface ProjectFeastState {
  project: string;
  /** Target share 0..100 from the Feast sliders. */
  share: number;
  /** Cost-equivalent spent by this project in the current usage window. */
  cost: number;
  eating: boolean;
  /** Whether it has a card that could start right now. */
  hasStartable: boolean;
}

/**
 * Weighted fair share by cost (decision 27). When a slot frees, give it to the eating project that is
 * furthest below its target share of the cost spent in this window. Projects with nothing to start lend
 * their share to the others (work-conserving).
 */
export function nextProject(states: ProjectFeastState[]): string | null {
  const candidates = states.filter((s) => s.eating && s.hasStartable);
  if (candidates.length === 0) return null;
  const eating = states.filter((s) => s.eating);
  const totalShare = eating.reduce((a, s) => a + s.share, 0) || eating.length;
  const totalCost = eating.reduce((a, s) => a + s.cost, 0);

  const ranked = candidates
    .map((s) => {
      const target =
        (totalShare === eating.length && eating.every((e) => e.share === 0) ? 1 : s.share) / totalShare;
      const actual = totalCost > 0 ? s.cost / totalCost : 0;
      return { s, deficit: target - actual };
    })
    .sort((a, b) => b.deficit - a.deficit || b.s.share - a.s.share || a.s.project.localeCompare(b.s.project));
  return ranked[0]?.s.project ?? null;
}

/** Each project's actual share (0..100) of the cost spent in the window, for the Feast display. */
export function actualShares(states: ProjectFeastState[]): Record<string, number> {
  const total = states.reduce((a, s) => a + s.cost, 0);
  return Object.fromEntries(states.map((s) => [s.project, total > 0 ? (s.cost / total) * 100 : 0]));
}
