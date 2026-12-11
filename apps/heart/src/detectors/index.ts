import type { Settings } from "@boros/shared";
import { breakerDetector } from "./breaker";
import { burstDetector } from "./bursts";
import { flappingDetector } from "./flapping";
import { idleDetector } from "./idle";
import type { TickDetectorDeps, TickInput } from "./input";
import { DetectorRegistry } from "./registry";
import { sharedCauseDetector } from "./shared-causes";
import { stallDetector } from "./stall";
import { throughputDetector } from "./throughput";
import { waitingOnHumanDetector } from "./waiting-on-human";

export type { CardStop, TickDetectorDeps, TickInput, WaitFacts, WaitingCase } from "./input";
export { type DetectorPass, DetectorRegistry } from "./registry";
export { EventWindow } from "./window";

/** How far back the detectors read the event log: the longest window any of them looks at. */
export function lookbackMinutes(s: Settings["detectors"]): number {
  return Math.max(
    s.throughput.windowMinutes,
    s.bursts.windowMinutes,
    2 * s.sharedCauses.windowMinutes,
    s.flapping.windowMinutes,
  );
}

/**
 * The heart's detectors (HEART-129), in the order they run: the existing checks first (the stall watch, the
 * 'nothing running' anomaly, the circuit breakers), then the system-level signals read from the event log, then the
 * states that wait for a person (HEART-155).
 */
export function heartDetectors(
  deps: TickDetectorDeps,
  settings: () => Settings["detectors"],
  problem: (e: unknown, where: string) => void,
): DetectorRegistry<TickInput> {
  return new DetectorRegistry<TickInput>(problem)
    .register(stallDetector(deps))
    .register(idleDetector(deps))
    .register(breakerDetector(deps))
    .register(throughputDetector(() => settings().throughput))
    .register(burstDetector(() => settings().bursts))
    .register(sharedCauseDetector(() => settings().sharedCauses))
    .register(flappingDetector(() => settings().flapping))
    .register(waitingOnHumanDetector(deps, () => settings().waitingOnHuman));
}
