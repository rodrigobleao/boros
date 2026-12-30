import { PolicySchema } from "@boros/kernel";
import type { GateRequest } from "../ports.ts";
import { ProjectConfigSchema } from "../project/project.ts";
import { APPROVED } from "./endings.ts";
import type { FakeWorld } from "./fakes.ts";
import type { FakeGate } from "./gate-rounds.ts";
import { EVERY_CHANGE_IS_READ, FILE_OF_THE_STREAM, letFileEnterTrunkOnce } from "./newer-trunk.ts";
import { TEST_PROJECT } from "./projects.ts";
import { FILE_OF_THE_TRUNK_ALONE, priceOfRun } from "./settled-clash.ts";

const LAST_GATE = "mutation";

export const PROJECT_WITH_LAST_MUTATION_GATE = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  gates: [
    ...TEST_PROJECT.gates,
    { name: LAST_GATE, command: ["pnpm", "mutation"], certain: true, unheld: true },
  ],
});

export const THREE_TRIES_AND_EVERY_CHANGE_IS_READ = PolicySchema.parse({
  ...EVERY_CHANGE_IS_READ,
  maxAttemptsPerStep: 3,
});

export function approveWhileFileEntersTrunk(world: FakeWorld) {
  letFileEnterTrunkOnce(world, FILE_OF_THE_TRUNK_ALONE);
  return APPROVED;
}

function refuseWhen(isRefused: boolean, printed: string): FakeGate {
  return isRefused ? { kind: "refused", printed } : { kind: "passed" };
}

export function refuseFirstPriceOnNewerTrunk(world: FakeWorld): void {
  const readFile = ({ workspace }: GateRequest, path: string) => world.memory.read(workspace.path, path);
  world.onGate = (_gate, _seen, request) =>
    refuseWhen(
      readFile(request, FILE_OF_THE_STREAM) === priceOfRun(1) &&
        readFile(request, FILE_OF_THE_TRUNK_ALONE) !== undefined,
      "The hours do not fit the price.",
    );
}

export function refusePricesAtLastGate(world: FakeWorld, refusedRuns: readonly number[]): void {
  const refused = refusedRuns.map(priceOfRun);
  world.onGate = ({ name }, _seen, { workspace }) =>
    refuseWhen(
      name === LAST_GATE && refused.includes(world.memory.read(workspace.path, FILE_OF_THE_STREAM) ?? ""),
      `${FILE_OF_THE_STREAM}:1: no test fails without this line`,
    );
}
