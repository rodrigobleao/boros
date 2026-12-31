import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { RoundCutShort } from "../gates/gate-runner.ts";
import { type GateSpec, GateSpecSchema } from "../project/project.ts";
import type { FakeGate } from "./gate-rounds.ts";
import { describeGateRunner } from "./gates-contract.ts";
import { letWorkSettle } from "./requests.ts";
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
  const countRun = (name: string) => runs.set(name, (runs.get(name) ?? 0) + 1);
  world.onGate = ({ name, command }, seen) => {
    countRun(name);
    return behaviourOf(command, seen);
  };
  const endOfHoldUp = Promise.withResolvers<void>();
  const walkRound = world.onGates;
  world.onGates = (request, isGivenUp) => {
    const [first] = request.gates;
    const verb = first?.command[0];
    if (first === undefined || verb !== "stay") {
      const ending = walkRound(request, isGivenUp);
      return verb === "outlast" ? endOfHoldUp.promise.then(() => ending) : ending;
    }
    countRun(first.name);
    return new Promise(() => {});
  };
  return {
    gates: world,
    workspace: { stream: StreamIdSchema.parse("stream-1"), path: "memory://stream-1" },
    passing: (name) => gate(name, ["pass"]),
    refusing: (name, printed) => gate(name, ["refuse", ...partsOf(printed)]),
    endedBySignal: (name, printed) => gate(name, ["abort", ...partsOf(printed)]),
    lasting: (name, timeoutMs, printed) => gate(name, ["last", ...partsOf(printed)], timeoutMs),
    staying: (name) => gate(name, ["stay"]),
    expecting: (name, variable, value) => gate(name, ["expect", variable, value]),
    without: (name, variable) => gate(name, ["absent", variable]),
    ran: (name) => runs.get(name) ?? 0,
    waiterHeldUp: {
      gatesOfBorosStartedAnew: world,
      outlastingTheHoldUp: (name) => gate(name, ["outlast"]),
      holdUpWhoeverWaits: async () => {
        await letWorkSettle();
        endOfHoldUp.resolve();
      },
    },
  };
});

describe("a round of the world in memory that was told to stop", () => {
  it("is no longer under way and starts again once it is forgotten, and the run of the same name stays stopped", async () => {
    const world = new FakeWorld();
    const stream = StreamIdSchema.parse("stream-1");
    const ref = { stream, id: EffectIdSchema.parse("round-1") };
    const workspace = { stream, path: "memory://stream-1" };
    const round = { ref, workspace, repository: "/repositories/shop.git", gates: [], environment: {} };
    world.left = [
      { kind: "gates", ref },
      { kind: "run", ref },
    ];
    await world.stop({ kind: "run", ref: { ...ref, id: EffectIdSchema.parse("round-2") } });
    await world.stop({ kind: "gates", ref: { ...ref, id: EffectIdSchema.parse("round-2") } });
    await world.forgetRound(ref);
    expect(await world.list()).toEqual([{ kind: "run", ref }]);
    expect(world.stopped).toHaveLength(2);

    await world.stop({ kind: "gates", ref });
    const refused = world.runRound(round);
    await expect(refused).rejects.toBeInstanceOf(RoundCutShort);
    await expect(refused).rejects.toThrow("was stopped");
    await world.forgetRound(ref);
    expect(await world.runRound(round)).toMatchObject({ kind: "passed" });
  });
});
