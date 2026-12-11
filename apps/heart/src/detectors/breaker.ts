import type { Detector, Signal } from "@boros/shared";
import type { TickDetectorDeps, TickInput } from "./input";

/**
 * Each project's circuit breaker (HEART-36) as a detector: the breaker still counts and opens by itself; a breaker that
 * is not closed raises the project's signal (critical while open, a warning while half-open). Quiet once it closes.
 */
export function breakerDetector(d: Pick<TickDetectorDeps, "breaker">): Detector<TickInput> {
  return {
    name: "breakers",
    detect: (input) => {
      const signals: Signal<TickInput>[] = [];
      for (const { slug } of input.projects) {
        const view = d.breaker(slug);
        if (view.state === "closed") continue;
        signals.push({
          detector: "breakers",
          key: slug,
          project: slug,
          card: view.trial,
          severity: view.state === "open" ? "critical" : "warning",
          summary: `${slug}'s circuit breaker is ${view.state.replace("_", "-")}: ${view.cause ?? "no cause recorded"}`,
          evidence: {
            events: [],
            facts: {
              state: view.state,
              cause: view.cause,
              openedAt: view.openedAt,
              halfOpenAt: view.halfOpenAt,
            },
          },
          quiet: () => d.breaker(slug).state === "closed",
        });
      }
      return signals;
    },
  };
}
