import type { BoardSample, Interval } from "./slo";

/** The board SLO samples each project once per minute of the window. */
export const BOARD_SAMPLE_MS = 60_000;

/** What the board SLO is measured from (boros#1374), read back from the event log. */
export interface BoardHistory {
  /** The projects measured: the registered ones. */
  projects: string[];
  /** Each project's board listings (`board.listed`), epoch ms, oldest first; the last one before the window included. */
  listings: Map<string, number[]>;
  /** When the user basked each project: the heart does not list a basked project's cards, so its board is not measured. */
  basked: Map<string, Interval[]>;
}

function covers(intervals: Interval[], t: number): boolean {
  return intervals.some((i) => t >= i.from && (i.to === null || t < i.to));
}

/**
 * The board samples of the window `[from, to]`: one per project and minute, holding the project's last listing at that
 * minute. A minute is not sampled before the project's first recorded listing (a new project, or history this release
 * did not record yet) nor while the project was basked. The minutes GitHub could not be reached are left to the SLO,
 * which excludes them.
 */
export function boardSamples(history: BoardHistory, window: { from: number; to: number }): BoardSample[] {
  const samples: BoardSample[] = [];
  for (const project of history.projects) {
    const listings = [...(history.listings.get(project) ?? [])].sort((a, b) => a - b);
    const basked = history.basked.get(project) ?? [];
    let last = -1;
    for (let at = window.from; at <= window.to; at += BOARD_SAMPLE_MS) {
      while (last + 1 < listings.length && (listings[last + 1] ?? Number.POSITIVE_INFINITY) <= at) last++;
      const listedAt = listings[last];
      if (listedAt === undefined || covers(basked, at)) continue;
      samples.push({ project, at, listedAt });
    }
  }
  return samples;
}
