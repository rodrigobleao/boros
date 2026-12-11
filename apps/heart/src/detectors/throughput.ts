import type { Detector, DetectorInput, LoggedEvent, Settings, Signal } from "@boros/shared";
import { byProject, distinctCards, statusChanges, within } from "./reads";

type Limits = Settings["detectors"]["throughput"];

/**
 * A card of the project merged: the heart records a merge as the card's move to done (`card.status_changed`);
 * `card.merged` counts too, should a writer record it.
 */
function merge(e: LoggedEvent): boolean {
  return e.kind === "card.merged" || (e.kind === "card.status_changed" && e.data.to === "done");
}

/**
 * Throughput collapsed (HEART-129): in a project, at least `minStarts` cards started in the first half of the window,
 * so they had time to finish, and no card merged in the whole window. Quiet once any card of the project merges (moves to done).
 */
export function throughputDetector<I extends DetectorInput>(limits: () => Limits): Detector<I> {
  return {
    name: "throughput",
    detect: (input) => {
      const l = limits();
      const window = within(input.events, input.now, l.windowMinutes);
      const half = new Date(input.now.getTime() - (l.windowMinutes / 2) * 60_000).toISOString();
      const merged = new Set(window.filter(merge).map((e) => e.project));
      const signals: Signal<I>[] = [];
      for (const [project, starts] of byProject(statusChanges(window, "in_progress"))) {
        if (merged.has(project)) continue;
        const early = starts.filter((s) => s.at < half);
        const cards = distinctCards(early);
        if (cards.length < l.minStarts) continue;
        const openedAt = input.now.toISOString();
        signals.push({
          detector: "throughput",
          key: project,
          project,
          card: null,
          severity: "warning",
          summary: `${cards.length} cards of ${project} started in the last ${l.windowMinutes} minutes and none merged`,
          evidence: {
            events: early.map((s) => s.seq),
            facts: { started: cards.length, merged: 0, windowMinutes: l.windowMinutes },
          },
          quiet: (later) => later.events.some((e) => merge(e) && e.project === project && e.at >= openedAt),
        });
      }
      return signals;
    },
  };
}
