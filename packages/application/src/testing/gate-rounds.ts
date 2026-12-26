import { type GateOutcome, MAX_GATE_DETAIL_CHARS } from "@boros/kernel";
import { cutToFirstLinesOfGate, type GateEvidence } from "../gate-runner.ts";
import { type GateRequest, PATCH_VARIABLE, type Work } from "../ports.ts";
import type { GateSpec } from "../project.ts";
import type { EffectRef } from "../run-contract.ts";

/** How one gate of a world in memory ended: it passed, it refused after printing something, or it ran past its time limit. */
export type FakeGate =
  | { readonly kind: "passed" }
  | { readonly kind: "refused"; readonly printed: string }
  | { readonly kind: "lasted" };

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

/** What a gate that did not pass says, within what an event may hold: the end of what it printed. */
function detailOf(gate: GateSpec, ended: Exclude<FakeGate, { kind: "passed" }>): string {
  if (ended.kind === "lasted") return `stopped after ${gate.timeoutMs} ms`;
  return ended.printed.slice(-MAX_GATE_DETAIL_CHARS);
}

/**
 * Where a round keeps how a gate ended, as the real adapter names the folder of the gate: the name
 * of the round, the position of the gate and its name, with only the characters a folder may have.
 */
function placeOf(request: GateRequest, gate: GateSpec, position: number): string {
  const { stream, id } = request.ref;
  return JSON.stringify([stream, id, position, gate.name.replaceAll(/[^A-Za-z0-9_-]/g, "-")]);
}

const EXIT_CODE_OF_A_REFUSAL = 1;

function evidenceOfEndedGate(gate: GateSpec, ended: Exclude<FakeGate, { kind: "passed" }>): GateEvidence {
  if (ended.kind === "lasted")
    return { kind: "failed", gate: gate.name, ending: { kind: "timed_out" }, firstLines: "" };
  const ending = { kind: "exited", exitCode: EXIT_CODE_OF_A_REFUSAL } as const;
  return { kind: "failed", gate: gate.name, ending, firstLines: cutToFirstLinesOfGate(ended.printed) };
}

/** What a round asks of a gate, as the real adapter writes it: the command, its time limit, the variables of the project and the container. */
function askedOf(request: GateRequest, gate: GateSpec): string {
  return JSON.stringify([gate.command, gate.timeoutMs, request.environment, request.inContainer?.container]);
}

export function removeRoundFromWork(work: Work[], { stream, id }: EffectRef): void {
  const isOther = ({ kind, ref }: Work) => kind !== "gates" || ref.stream !== stream || ref.id !== id;
  work.splice(0, work.length, ...work.filter(isOther));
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
      if (ended.kind !== "passed") return { kind: "failed", gate: gate.name, detail: detailOf(gate, ended) };
    }
    return { kind: "passed" };
  }

  evidenceOfFailedGate(request: GateRequest): GateEvidence | undefined {
    for (const [index, gate] of request.gates.entries()) {
      const kept = this.kept.get(placeOf(request, gate, index + 1));
      if (kept?.asked !== askedOf(request, gate)) return undefined;
      if (kept.ended.kind !== "passed") return evidenceOfEndedGate(gate, kept.ended);
    }
    return undefined;
  }

  forgetRound({ stream, id }: EffectRef): void {
    const startOfItsPlaces = JSON.stringify([stream, id]).replace(/\]$/, ",");
    for (const place of [...this.kept.keys()])
      if (place.startsWith(startOfItsPlaces)) this.kept.delete(place);
  }
}
