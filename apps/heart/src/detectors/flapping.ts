import type { CardStatus, Detector, DetectorInput, Settings, Signal } from "@boros/shared";
import { type StatusChange, statusChanges, within } from "./reads";

type Limits = Settings["detectors"]["flapping"];

const SETTLED: ReadonlySet<CardStatus> = new Set<CardStatus>(["done", "cancelled"]);

/**
 * Flapping (HEART-129): a card entering the same status `repeats` times within the window (in progress, Ready, in
 * progress…), or the connection changing `connectivityChanges` times. A card's signal is quiet once it settles (done,
 * cancelled) or its status has not changed for a whole window; the connection's once it changed less than twice in one.
 */
export function flappingDetector<I extends DetectorInput>(limits: () => Limits): Detector<I> {
  return {
    name: "flapping",
    detect: (input) => {
      const l = limits();
      const window = within(input.events, input.now, l.windowMinutes);
      const signals: Signal<I>[] = [];
      const perCard = new Map<string, StatusChange[]>();
      for (const c of statusChanges(window)) {
        const key = `${c.project}/${c.card}`;
        perCard.set(key, [...(perCard.get(key) ?? []), c]);
      }
      for (const [key, changes] of perCard) {
        const entries = new Map<CardStatus, number>();
        for (const c of changes) entries.set(c.to, (entries.get(c.to) ?? 0) + 1);
        const [status, times] = [...entries].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
        const last = changes.at(-1);
        if (!status || !last || times < l.repeats || SETTLED.has(last.to)) continue;
        signals.push({
          detector: "flapping",
          key,
          project: last.project,
          card: last.card,
          severity: "warning",
          summary: `${last.card} entered ${status} ${times} times within ${l.windowMinutes} minutes`,
          evidence: {
            events: changes.map((c) => c.seq),
            facts: { status, times, windowMinutes: l.windowMinutes },
          },
          quiet: (later) => {
            const recent = statusChanges(within(later.events, later.now, limits().windowMinutes)).filter(
              (c) => c.project === last.project && c.card === last.card,
            );
            const now = recent.at(-1);
            return now === undefined || SETTLED.has(now.to);
          },
        });
      }
      const connectivity = window.filter((e) => e.kind === "connectivity.changed");
      if (connectivity.length >= l.connectivityChanges)
        signals.push({
          detector: "flapping",
          key: "connectivity",
          project: "",
          card: null,
          severity: "warning",
          summary: `the connection changed ${connectivity.length} times within ${l.windowMinutes} minutes`,
          evidence: {
            events: connectivity.map((e) => e.seq),
            facts: { changes: connectivity.length, windowMinutes: l.windowMinutes },
          },
          quiet: (later) =>
            within(later.events, later.now, limits().windowMinutes).filter(
              (e) => e.kind === "connectivity.changed",
            ).length < 2,
        });
      return signals;
    },
  };
}
