import { type GateOutcome, MAX_GATE_DETAIL_CHARS } from "@boros/kernel";
import type { IsWaitGivenUp } from "../agent/closing.ts";
import type { EffectRef } from "../agent/run-contract.ts";
import {
  cutToFirstLinesOfGate,
  type EndingOfRound,
  type GateEvidence,
  type GateOfRound,
  type OutcomeOfGateNotPassed,
  PATCH_VARIABLE,
  RoundCutShort,
  type TimeOfGate,
  type WithoutTimes,
} from "../gates/gate-runner.ts";
import type { GateRequest, Work } from "../ports.ts";
import type { GateSpec } from "../project/project.ts";
import { replaceLinesThatHoldKeys } from "../shared/lines-that-hold-keys.ts";
import type { FakeProcessesLeft } from "./work-outside.ts";

export type FakeGate = { readonly tookMs?: number } & (
  | { readonly kind: "passed" }
  | { readonly kind: "refused"; readonly printed: string; readonly exitCode?: number }
  | { readonly kind: "ended_by_signal"; readonly exitCode: number | null; readonly printed: string }
  | { readonly kind: "lasted"; readonly printed: string }
);

/** What a test says one gate does, given what its command would find in its environment. */
export type OnGate = (
  gate: GateSpec,
  seen: Readonly<Record<string, string>>,
  request: GateRequest,
) => FakeGate;

type ScriptedTime = Omit<TimeOfGate, "indexInRound"> & Partial<Pick<TimeOfGate, "indexInRound">>;

export type ScriptedRound = (
  | WithoutTimes<GateOutcome>
  | (OutcomeOfGateNotPassed & { readonly indexInRound: number })
) & { readonly times?: readonly ScriptedTime[] | undefined };

export type OnRound = (
  request: GateRequest,
  isGivenUp?: IsWaitGivenUp,
) => ScriptedRound | Promise<ScriptedRound>;

const TIME_OF_A_FAKE_GATE_MS = 1_000;

function timeOfFakeGate(gate: GateSpec, indexInRound: number, ended: FakeGate): TimeOfGate {
  const unlessSaidMs = ended.kind === "lasted" ? gate.timeoutMs : TIME_OF_A_FAKE_GATE_MS;
  const tookMs = ended.tookMs ?? unlessSaidMs;
  return { gate: gate.name, indexInRound, tookMs, limitMs: gate.timeoutMs };
}

function timesOfScriptedGates(gates: readonly GateSpec[]): TimeOfGate[] {
  return gates.map((gate, index) => timeOfFakeGate(gate, index, { kind: "passed" }));
}

function completeEndingOfScriptedRound({ gates }: GateRequest, scripted: ScriptedRound): EndingOfRound {
  const scriptedTimes = scripted.times?.map((time, place) => ({ indexInRound: place, ...time }));
  if (scripted.kind === "passed") {
    return { ...scripted, times: scriptedTimes ?? timesOfScriptedGates(gates) };
  }
  const indexInRound =
    "indexInRound" in scripted
      ? scripted.indexInRound
      : gates.findIndex(({ name }) => name === scripted.gate);
  const times = scriptedTimes ?? timesOfScriptedGates(gates.slice(0, indexInRound + 1));
  return { ...scripted, indexInRound, times };
}

function variablesSeenByGate(
  { environment, patch }: GateRequest,
  gate: GateOfRound,
  place: string,
): Readonly<Record<string, string>> {
  if (gate.unheld) return { ...environment, HOME: `memory://home/${place}`, TMPDIR: `memory://tmp/${place}` };
  return patch === undefined ? environment : { ...environment, [PATCH_VARIABLE]: patch };
}

type FakeGateNotPassed = Exclude<FakeGate, { kind: "passed" }>;

const EXIT_CODE_OF_A_REFUSAL = 1;

function describeEndOfFakeGate(gate: GateSpec, ended: FakeGateNotPassed): string {
  if (ended.kind === "refused") return `exit code ${ended.exitCode ?? EXIT_CODE_OF_A_REFUSAL}`;
  if (ended.kind === "lasted") return `stopped after ${gate.timeoutMs} ms`;
  const exitCode = ended.exitCode === null ? "no exit code" : `exit code ${ended.exitCode}`;
  return `ended by a signal, with ${exitCode}`;
}

function refusalOfFakeGate(gate: GateSpec, printed: string): OutcomeOfGateNotPassed {
  return { kind: "failed", gate: gate.name, detail: printed.slice(-MAX_GATE_DETAIL_CHARS) };
}

function outcomeOfFakeGateNotPassed(gate: GateOfRound, ended: FakeGateNotPassed): OutcomeOfGateNotPassed {
  const printed = replaceLinesThatHoldKeys(ended.printed);
  const ending = describeEndOfFakeGate(gate, ended);
  if (!gate.judgesNoWork) {
    if (ended.kind === "refused") return refusalOfFakeGate(gate, printed);
    if (ended.kind === "lasted" && printed !== "") return refusalOfFakeGate(gate, `${printed}\n${ending}`);
  }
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

function evidenceOfEndedGate(gate: GateSpec, ended: FakeGateNotPassed): GateEvidence {
  const left = { gate: gate.name, firstLines: cutToFirstLinesOfGate(ended.printed) };
  switch (ended.kind) {
    case "refused":
      return {
        ...left,
        kind: "failed",
        ending: { kind: "exited", exitCode: ended.exitCode ?? EXIT_CODE_OF_A_REFUSAL },
      };
    case "lasted":
      return { ...left, kind: "failed", ending: { kind: "timed_out" } };
    case "ended_by_signal":
      return { ...left, kind: "failed", ending: { kind: "signalled", exitCode: ended.exitCode } };
  }
}

function askedOf(request: GateRequest, gate: GateOfRound): string {
  const { environment, inContainer } = request;
  const { command, timeoutMs, unheld = false, lostStartsOfItsRun = 0 } = gate;
  const container = inContainer?.container;
  return JSON.stringify({ command, timeoutMs, environment, container, unheld, lostStartsOfItsRun });
}

class RoundsUnderWay {
  private readonly rounds = new Map<string, { readonly ref: EffectRef; readonly cutShort: () => void }>();

  async waitForRound(ref: EffectRef, outcome: Promise<ScriptedRound>): Promise<ScriptedRound> {
    const name = JSON.stringify([ref.stream, ref.id]);
    const { promise: cut, reject } = Promise.withResolvers<never>();
    const why = `The round ${ref.id} ended without saying how.`;
    const round = { ref, cutShort: () => reject(new RoundCutShort(why)) };
    this.rounds.set(name, round);
    try {
      return await Promise.race([outcome, cut]);
    } finally {
      if (this.rounds.get(name) === round) this.rounds.delete(name);
    }
  }

  cutRoundShort({ stream, id }: EffectRef): undefined {
    const name = JSON.stringify([stream, id]);
    this.rounds.get(name)?.cutShort();
    this.rounds.delete(name);
  }

  listRounds(): Work[] {
    return [...this.rounds.values()].map(({ ref }) => ({ kind: "gates", ref }));
  }
}

function removeRoundFromWork(work: Work[], { stream, id }: EffectRef): void {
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
  readonly underWay = new RoundsUnderWay();
  private readonly processesLeft: FakeProcessesLeft;

  constructor(processesLeft: FakeProcessesLeft) {
    this.processesLeft = processesLeft;
  }

  /** The gates run one after the other, and the first that does not pass ends the round. */
  walk(request: GateRequest, onGate: OnGate, isGivenUp?: IsWaitGivenUp): EndingOfRound {
    const placed = request.gates.map((gate, index) => ({
      gate,
      place: placeOf(request, gate, index + 1),
      asked: askedOf(request, gate),
    }));
    for (const { place, asked } of placed) if (this.kept.get(place)?.asked !== asked) this.kept.delete(place);
    const times: TimeOfGate[] = [];
    for (const [indexInRound, { gate, place, asked }] of placed.entries()) {
      if (isGivenUp?.()) throw new RoundCutShort(`Nobody waits for the gate ${gate.name}.`);
      const ended =
        this.kept.get(place)?.ended ?? onGate(gate, variablesSeenByGate(request, gate, place), request);
      this.kept.set(place, { asked, ended });
      times.push(timeOfFakeGate(gate, indexInRound, ended));
      if (ended.kind !== "passed") return { ...outcomeOfFakeGateNotPassed(gate, ended), indexInRound, times };
    }
    return { kind: "passed", times };
  }

  async waitForScriptedRound(request: GateRequest, outcome: ReturnType<OnRound>): Promise<EndingOfRound> {
    try {
      const scripted = "kind" in outcome ? outcome : await this.underWay.waitForRound(request.ref, outcome);
      return completeEndingOfScriptedRound(request, scripted);
    } finally {
      this.processesLeft.endAfterWork({ kind: "gates", ref: request.ref });
    }
  }

  evidenceOfFailedGate(request: GateRequest): GateEvidence | undefined {
    for (const [index, gate] of request.gates.entries()) {
      const kept = this.kept.get(placeOf(request, gate, index + 1));
      if (kept?.asked !== askedOf(request, gate)) return undefined;
      if (kept.ended.kind !== "passed") return evidenceOfEndedGate(gate, kept.ended);
    }
    return undefined;
  }

  placesKept(): string[] {
    return [...this.kept.keys()];
  }

  forgetRound(ref: EffectRef, listsOfWork: readonly Work[][]): void {
    for (const work of listsOfWork) removeRoundFromWork(work, ref);
    this.processesLeft.forgetWork({ kind: "gates", ref });
    this.underWay.cutRoundShort(ref);
    const { stream, id } = ref;
    const startOfItsPlaces = JSON.stringify([stream, id]).replace(/\]$/, ",");
    for (const place of [...this.kept.keys()])
      if (place.startsWith(startOfItsPlaces)) this.kept.delete(place);
  }
}
