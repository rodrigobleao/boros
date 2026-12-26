import { StreamIdSchema } from "@boros/kernel";
import { type GateSpec, GateSpecSchema } from "../project.ts";
import type { FakeGate } from "./gate-rounds.ts";
import { describeGateRunner } from "./gates-contract.ts";
import { FakeWorld } from "./world.ts";

/** The longest part of a command: a long text that a gate prints is cut in parts of this size. */
const PART_CHARS = 1_000;

const gate = (name: string, command: string[], timeoutMs?: number): GateSpec =>
  GateSpecSchema.parse({ name, command, timeoutMs });

const partsOf = (text: string): string[] =>
  Array.from({ length: Math.ceil(text.length / PART_CHARS) }, (_, n) =>
    text.slice(n * PART_CHARS, (n + 1) * PART_CHARS),
  );

/**
 * What one gate does, read from its command as a small script. Only the gate itself is scripted:
 * the order, the detail, the remembering and the environment are the world's.
 */
function behaviourOf([verb, ...rest]: readonly string[], seen: Readonly<Record<string, string>>): FakeGate {
  const [variable = "", value] = rest;
  if (verb === "refuse") return { kind: "refused", printed: rest.join("") };
  if (verb === "last") return { kind: "lasted", printed: rest.join("") };
  if (verb === "abort") return { kind: "ended_by_signal", exitCode: 134, printed: rest.join("") };
  if (verb === "expect" && seen[variable] !== value)
    return { kind: "refused", printed: `${variable} is ${seen[variable]}` };
  if (verb === "absent" && variable in seen) return { kind: "refused", printed: `${variable} is there` };
  return { kind: "passed" };
}

describeGateRunner("the world in memory", () => {
  const world = new FakeWorld();
  const runs = new Map<string, number>();
  world.onGate = ({ name, command }, seen) => {
    runs.set(name, (runs.get(name) ?? 0) + 1);
    return behaviourOf(command, seen);
  };
  return {
    gates: world,
    workspace: { stream: StreamIdSchema.parse("stream-1"), path: "memory://stream-1" },
    passing: (name) => gate(name, ["pass"]),
    refusing: (name, printed) => gate(name, ["refuse", ...partsOf(printed)]),
    endedBySignal: (name, printed) => gate(name, ["abort", ...partsOf(printed)]),
    lasting: (name, timeoutMs, printed) => gate(name, ["last", ...partsOf(printed)], timeoutMs),
    expecting: (name, variable, value) => gate(name, ["expect", variable, value]),
    without: (name, variable) => gate(name, ["absent", variable]),
    ran: (name) => runs.get(name) ?? 0,
  };
});
