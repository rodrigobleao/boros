import { PolicySchema } from "@boros/kernel";
import type { RunRequest } from "../agent/run-contract.ts";
import { TEST_POLICY } from "./projects.ts";
import type { FakeWorld } from "./world.ts";

export const POLICY_OF_SHORT_LADDER = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 2,
  gates: { ...TEST_POLICY.gates, rerunsOnFailure: 0 },
  replan: { times: 0 },
});

export function requestsAtLadderEnd(world: FakeWorld): RunRequest[] {
  return world.requests.filter(({ purpose }) => purpose === "analyze");
}
