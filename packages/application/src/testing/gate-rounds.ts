import { type GateOutcome, MAX_GATE_DETAIL_CHARS } from "@boros/kernel";
import { type GateRequest, PATCH_VARIABLE } from "../ports.ts";
import type { GateSpec } from "../project.ts";

export type FakeGate =
  | { readonly kind: "passed" }
  | { readonly kind: "refused"; readonly printed: string }
  | { readonly kind: "ended_by_signal"; readonly exitCode: number | null; readonly printed: string }
  | { readonly kind: "lasted"; readonly printed: string };

/** What a test says one gate does, given what its command would find in its environment. */
export type OnGate = (
  gate: GateSpec,
  seen: Readonly<Record<string, string>>,
  request: GateRequest,
) => FakeGate;

/** What every command of a round finds: the variables of the project, and the patch on top of them when there is one. */
function seenBy(request: GateRequest): Readonly<Record<string, string>> {
  const { environment, patch } = request;
  return patch === undefined ? environment : { ...environment, [PATCH_VARIABLE]: patch };
}

type FakeGateNotPassed = Exclude<FakeGate, { kind: "passed" }>;

function describeEndOfFakeGate(
  gate: GateSpec,
  ended: Exclude<FakeGateNotPassed, { kind: "refused" }>,
): string {
  if (ended.kind === "lasted") return `stopped after ${gate.timeoutMs} ms`;
  const exitCode = ended.exitCode === null ? "no exit code" : `exit code ${ended.exitCode}`;
  return `ended by a signal, with ${exitCode}`;
}

function refusalOfFakeGate(gate: GateSpec, printed: string): GateOutcome {
  return { kind: "failed", gate: gate.name, detail: printed.slice(-MAX_GATE_DETAIL_CHARS) };
}

function outcomeOfFakeGateNotPassed(gate: GateSpec, ended: FakeGateNotPassed): GateOutcome {
  const { printed } = ended;
  if (ended.kind === "refused") return refusalOfFakeGate(gate, printed);
  const ending = describeEndOfFakeGate(gate, ended);
  if (ended.kind === "lasted" && printed !== "") return refusalOfFakeGate(gate, `${printed}\n${ending}`);
  const detail = `${ending}\n${printed === "" ? "It printed nothing." : printed}`;
  return { kind: "could_not_run", gate: gate.name, detail: detail.slice(0, MAX_GATE_DETAIL_CHARS) };
}

/**
 * Where a round keeps how a gate ended, as the real adapter names the folder of the gate: the name
 * of the round, the position of the gate and its name, with only the characters a folder may have.
 */
function placeOf(request: GateRequest, gate: GateSpec, position: number): string {
  const { stream, id } = request.ref;
  return JSON.stringify([stream, id, position, gate.name.replaceAll(/[^A-Za-z0-9_-]/g, "-")]);
}

/** What a round asks of a gate, as the real adapter writes it: the command, its time limit, the variables of the project and the container. */
function askedOf(request: GateRequest, gate: GateSpec): string {
  return JSON.stringify([gate.command, gate.timeoutMs, request.environment, request.inContainer?.container]);
}

/**
 * How the gate at each place of each round ended, and what it had been asked. Like the real
 * adapter, a round asked again goes on from where it was: a gate that ended and is asked the same
 * is not run again. A place that is now asked something else forgets what it held before any gate
 * runs, so going back to the earlier ask runs the gate anew. A place that the round no longer goes
 * through keeps what it holds, as the adapter keeps the evidence of a gate that ended.
 */
export class RememberedGates {
  private readonly kept = new Map<string, { readonly asked: string; readonly ended: FakeGate }>();

  /** The gates run one after the other, and the first that does not pass ends the round. */
  walk(request: GateRequest, onGate: OnGate): GateOutcome {
    const seen = seenBy(request);
    const placed = request.gates.map((gate, index) => ({
      gate,
      place: placeOf(request, gate, index + 1),
      asked: askedOf(request, gate),
    }));
    for (const { place, asked } of placed) if (this.kept.get(place)?.asked !== asked) this.kept.delete(place);
    for (const { gate, place, asked } of placed) {
      const ended = this.kept.get(place)?.ended ?? onGate(gate, seen, request);
      this.kept.set(place, { asked, ended });
      if (ended.kind !== "passed") return outcomeOfFakeGateNotPassed(gate, ended);
    }
    return { kind: "passed" };
  }
}
