import type { GateOutcome } from "@boros/kernel";

export function timesOfFakeGates(...gates: readonly string[]): NonNullable<GateOutcome["times"]> {
  return gates.map((gate) => ({ gate, tookMs: 1_000, limitMs: 300_000 }));
}
