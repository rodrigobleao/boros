import type { Detector, DetectorInput, Settings, Signal } from "@boros/shared";
import { byProject, distinctCards, statusChanges, within } from "./reads";

type Limits = Settings["detectors"]["bursts"];

/**
 * A burst of blocked cards (HEART-129): at least `blockedCards` cards of one project blocked within the window. Quiet
 * once no card of the project was blocked for a whole window.
 */
export function burstDetector<I extends DetectorInput>(limits: () => Limits): Detector<I> {
  return {
    name: "bursts",
    detect: (input) => {
      const l = limits();
      const signals: Signal<I>[] = [];
      const blocked = statusChanges(within(input.events, input.now, l.windowMinutes), "blocked");
      for (const [project, changes] of byProject(blocked)) {
        const cards = distinctCards(changes);
        if (cards.length < l.blockedCards) continue;
        signals.push({
          detector: "bursts",
          key: project,
          project,
          card: null,
          severity: "warning",
          summary: `${cards.length} cards of ${project} were blocked within ${l.windowMinutes} minutes`,
          evidence: {
            events: changes.map((c) => c.seq),
            facts: { blocked: cards.length, windowMinutes: l.windowMinutes },
          },
          quiet: (later) =>
            !statusChanges(within(later.events, later.now, limits().windowMinutes), "blocked").some(
              (c) => c.project === project,
            ),
        });
      }
      return signals;
    },
  };
}
