import { type GateOutcome, MAX_GATE_DETAIL_CHARS } from "@boros/kernel";
import { type GateRequest, PATCH_VARIABLE } from "../ports.ts";
import type { GateSpec } from "../project.ts";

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

/** Like the real adapter, the gates run one after the other, and the first that does not pass ends the round. */
export function walk(request: GateRequest, onGate: OnGate): GateOutcome {
  const seen = seenBy(request);
  for (const gate of request.gates) {
    const ended = onGate(gate, seen, request);
    if (ended.kind !== "passed") return { kind: "failed", gate: gate.name, detail: detailOf(gate, ended) };
  }
  return { kind: "passed" };
}

/** The outcome of every round that was answered, by its name: like the real adapter, a round asked again is not run twice. */
export class RememberedRounds {
  private readonly outcomes = new Map<string, GateOutcome>();

  answer(request: GateRequest, run: (request: GateRequest) => GateOutcome): GateOutcome {
    const name = JSON.stringify([request.ref.stream, request.ref.id]);
    const kept = this.outcomes.get(name);
    if (kept) return kept;
    const outcome = run(request);
    this.outcomes.set(name, outcome);
    return outcome;
  }
}
