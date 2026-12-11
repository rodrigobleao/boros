import type { Detector, Signal } from "@boros/shared";
import type { TickDetectorDeps, TickInput } from "./input";

/**
 * The stall watch (FIX-189) as a detector: each project's cards in progress, in review or merging are sampled, and
 * a ladder step taken on a card raises its signal (a warning for a nudge or a kill-and-resume, critical once it
 * escalates). Quiet once the card shows progress or leaves those statuses. Offline, the watch waits, as before.
 */
export function stallDetector(d: Pick<TickDetectorDeps, "watchStalls" | "progressed">): Detector<TickInput> {
  return {
    name: "stalls",
    detect: (input) => {
      if (!input.online) return [];
      const signals: Signal<TickInput>[] = [];
      const at = input.now.getTime();
      for (const project of input.projects)
        for (const step of d.watchStalls(project)) {
          const slug = project.slug;
          signals.push({
            detector: "stalls",
            key: `${slug}/${step.card}`,
            project: slug,
            card: step.card,
            severity: step.step === "escalate" ? "critical" : "warning",
            summary: step.reason,
            evidence: { events: [], facts: { step: step.step } },
            quiet: () => d.progressed(slug, step.card, at),
          });
        }
      return signals;
    },
  };
}
