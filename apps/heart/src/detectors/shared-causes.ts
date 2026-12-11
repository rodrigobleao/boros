import type { Detector, DetectorInput, LoggedEvent, Settings, Signal } from "@boros/shared";
import { distinctCards, type StatusChange, statusChanges, within } from "./reads";

type Limits = Settings["detectors"]["sharedCauses"];

/** A system event that can block many cards at once, named so the same cause keeps one key; null for any other. */
function causeOf(e: LoggedEvent): string | null {
  switch (e.kind) {
    case "heart.started":
      return `release ${e.data.version}`;
    case "connectivity.changed":
      return e.data.state === "online" ? null : `connectivity ${e.data.state}`;
    case "quota.refused":
      return `quota ${e.data.runtime} ${e.data.window}`;
    case "budget.hold_changed":
      return e.data.until === null ? null : "GitHub budget hold";
    default:
      return null;
  }
}

/**
 * A shared cause (HEART-129): at least `cards` cards, in any project, blocked within the window after one system event
 * (a release starting, going offline, a quota refusal, a GitHub budget hold). Each block counts for the latest such
 * event before it. Quiet once no card was blocked for a whole window.
 */
export function sharedCauseDetector<I extends DetectorInput>(limits: () => Limits): Detector<I> {
  return {
    name: "shared-causes",
    detect: (input) => {
      const l = limits();
      const window = within(input.events, input.now, 2 * l.windowMinutes);
      const groups = new Map<string, { cause: LoggedEvent; name: string; blocks: StatusChange[] }>();
      let latest: { cause: LoggedEvent; name: string } | null = null;
      for (const e of window) {
        const name = causeOf(e);
        if (name) {
          latest = { cause: e, name };
          continue;
        }
        const [block] = statusChanges([e], "blocked");
        if (!block || !latest) continue;
        if (Date.parse(block.at) - Date.parse(latest.cause.at) > l.windowMinutes * 60_000) continue;
        const key = `${latest.name}@${latest.cause.seq}`;
        const group = groups.get(key) ?? { ...latest, blocks: [] };
        group.blocks.push(block);
        groups.set(key, group);
      }
      const signals: Signal<I>[] = [];
      for (const { cause, name, blocks } of groups.values()) {
        const cards = distinctCards(blocks);
        if (cards.length < l.cards) continue;
        signals.push({
          detector: "shared-causes",
          key: name,
          project: "",
          card: null,
          severity: "critical",
          summary: `${cards.length} cards were blocked within ${l.windowMinutes} minutes after ${name}: likely one shared cause`,
          evidence: {
            events: [cause.seq, ...blocks.map((b) => b.seq)],
            facts: {
              cause: name,
              blocked: cards.length,
              projects: new Set(blocks.map((b) => b.project)).size,
            },
          },
          quiet: (later) =>
            statusChanges(within(later.events, later.now, limits().windowMinutes), "blocked").length === 0,
        });
      }
      return signals;
    },
  };
}
