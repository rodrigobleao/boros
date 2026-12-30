import type { GateSpec, TimeOfGate } from "@boros/application";
import type { ExecResult } from "@boros/jobs";

export function tellTimeOfGate(gate: GateSpec, indexInRound: number, { tookMs }: ExecResult): TimeOfGate {
  return { gate: gate.name, indexInRound, tookMs, limitMs: gate.timeoutMs };
}
