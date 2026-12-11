import type { Detector, Signal } from "@boros/shared";
import type { TickDetectorDeps, TickInput } from "./input";

/**
 * The 'nothing running' anomaly check (FIX-189) as a detector: when it acts, its outcome raises the project's signal
 * (info when it started a card itself, critical when it filed a bug); when every Ready card waits for a stated reason,
 * nothing is raised. Quiet once the anomaly no longer holds.
 */
export function idleDetector(d: Pick<TickDetectorDeps, "checkIdle" | "idleHolds">): Detector<TickInput> {
  return {
    name: "idle",
    detect: (input) => {
      const signals: Signal<TickInput>[] = [];
      for (const outcome of d.checkIdle(input)) {
        if (outcome.outcome === "explained") continue;
        const { project } = outcome;
        const started = outcome.outcome === "started";
        signals.push({
          detector: "idle",
          key: project,
          project,
          card: started ? outcome.card : null,
          severity: started ? "info" : "critical",
          summary: started
            ? `${project} had Ready cards and nothing running: the anomaly check started ${outcome.card}`
            : `${project} has Ready cards and nothing running, and none can start (${outcome.cards.join(", ")})`,
          evidence: {
            events: [],
            facts: started
              ? { outcome: "started", card: outcome.card }
              : { outcome: "bug", cards: outcome.cards.join(",") },
          },
          quiet: () => !d.idleHolds(project),
        });
      }
      return signals;
    },
  };
}
