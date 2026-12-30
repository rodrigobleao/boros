import { EffectIdSchema } from "@boros/kernel";
import { expect } from "vitest";
import type { EndingOfRound } from "../gates/gate-runner.ts";
import type { GateRequest } from "../ports.ts";
import type { GatesUnderTest } from "./gates-contract.ts";
import { TEST_PROJECT } from "./projects.ts";

export type MakeGates = () => GatesUnderTest | Promise<GatesUnderTest>;

export const LIMIT_MS = 1_000;
export const LIMIT_WITH_TIME_TO_PRINT_MS = 3_000;

export function roundNamed(
  id: string,
  { workspace }: GatesUnderTest,
  gates: GateRequest["gates"],
): GateRequest {
  const ref = { stream: workspace.stream, id: EffectIdSchema.parse(id) };
  return { ref, workspace, repository: TEST_PROJECT.repository, gates, environment: {} };
}

export function sameEndingWithAnyTimes(ending: EndingOfRound): EndingOfRound {
  return { ...ending, times: ending.times.map((time) => ({ ...time, tookMs: expect.any(Number) })) };
}
