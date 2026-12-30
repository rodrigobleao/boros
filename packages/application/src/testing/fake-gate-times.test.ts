import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { GateRequest } from "../ports.ts";
import { GateSpecSchema } from "../project/project.ts";
import type { FakeGate } from "./gate-rounds.ts";
import { TEST_PROJECT } from "./projects.ts";
import { FakeWorld } from "./world.ts";

const TESTS_THAT_REFUSE = { kind: "failed", gate: "tests", detail: "1 failed" } as const;

function roundOf(...names: string[]): GateRequest {
  const stream = StreamIdSchema.parse("stream-1");
  return {
    ref: { stream, id: EffectIdSchema.parse("round-1") },
    workspace: { stream, path: "memory://stream-1" },
    repository: TEST_PROJECT.repository,
    gates: names.map((name) => GateSpecSchema.parse({ name, command: [name], timeoutMs: 5_000 })),
    environment: {},
  };
}

describe("how long a gate of the world in memory took", () => {
  it("is what the test says, also when the round is asked again and the test says otherwise by then", async () => {
    const world = new FakeWorld();
    const ended: Record<string, FakeGate> = {
      lint: { kind: "passed", tookMs: 0 },
      tests: { kind: "refused", printed: "1 failed", tookMs: 4_900 },
    };
    world.onGate = ({ name }) => ended[name] ?? { kind: "passed" };
    const asked = roundOf("lint", "tests", "later");
    const times = [
      { gate: "lint", indexInRound: 0, tookMs: 0, limitMs: 5_000 },
      { gate: "tests", indexInRound: 1, tookMs: 4_900, limitMs: 5_000 },
    ];

    expect((await world.runRound(asked)).times).toEqual(times);
    world.onGate = () => ({ kind: "passed", tookMs: 7 });
    expect((await world.runRound(asked)).times).toEqual(times);
  });

  it("is a second when the test does not say, and the whole limit for one that went past it", async () => {
    const world = new FakeWorld();
    world.onGate = ({ name }) =>
      name === "slow" ? { kind: "lasted", printed: "still at it" } : { kind: "passed" };

    expect((await world.runRound(roundOf("lint", "slow"))).times).toEqual([
      { gate: "lint", indexInRound: 0, tookMs: 1_000, limitMs: 5_000 },
      { gate: "slow", indexInRound: 1, tookMs: 5_000, limitMs: 5_000 },
    ]);
  });

  it("is told up to the gate that ended a round that the test scripts whole", async () => {
    const world = new FakeWorld();
    const asked = roundOf("lint", "tests", "tests", "later");
    const namesTold = async () => (await world.runRound(asked)).times.map(({ gate }) => gate);

    world.onGates = () => ({ kind: "passed" });
    expect(await namesTold()).toEqual(["lint", "tests", "tests", "later"]);
    world.onGates = () => TESTS_THAT_REFUSE;
    expect(await namesTold()).toEqual(["lint", "tests"]);
    world.onGates = () => ({ ...TESTS_THAT_REFUSE, indexInRound: 2 });
    expect(await namesTold()).toEqual(["lint", "tests", "tests"]);
  });

  it("is what a round that the test scripts whole says of it", async () => {
    const world = new FakeWorld();
    const times = [{ gate: "tests", indexInRound: 0, tookMs: 12, limitMs: 34 }];
    for (const scripted of [{ kind: "passed" } as const, TESTS_THAT_REFUSE]) {
      world.onGates = () => ({ ...scripted, times });
      expect((await world.runRound(roundOf("tests"))).times).toEqual(times);
    }
  });
});
