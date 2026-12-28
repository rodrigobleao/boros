import { MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import type { RunEnding, RunRequest } from "../agent/run-contract.ts";
import { DONE, type FakeEnding } from "./endings.ts";
import { TEST_POLICY } from "./projects.ts";
import { FakeWorld } from "./world.ts";

const LIMIT_MS = 60 * MS_PER_MINUTE;
const strongest = { runtime: "fake", model: "the-strongest" };

export const NOTES = "src/notes.ts";
export const LINE_OF_EACH_RUN = "a run was here\n";

export const EVERY_RUNG = PolicySchema.parse({
  ...TEST_POLICY,
  gates: { rerunsOnFailure: 0 },
  maxAttemptsPerStep: 3,
  routes: { ...TEST_POLICY.routes, diagnose: strongest, rescue: strongest, compete: [strongest] },
});

export const PAST_LIMIT = {
  kind: "failed",
  why: "The run passed its time limit of 60 minutes and was stopped.",
  cause: "time_limit",
} as const satisfies RunEnding;

export type RunOfWorld = { readonly ending: FakeEnding; readonly commandsMs?: number };

export const IN_COMMANDS: RunOfWorld = { ending: PAST_LIMIT, commandsMs: LIMIT_MS / 2 + 1 };
export const IN_THE_MODEL: RunOfWorld = { ending: PAST_LIMIT, commandsMs: LIMIT_MS / 2 };
export const NOT_MEASURED: RunOfWorld = { ending: PAST_LIMIT };
export const FINISHED: RunOfWorld = { ending: DONE };

export const SMALLER_STEPS = [
  { title: "Add the fields", instructions: "Only the fields." },
  { title: "Add the prices", instructions: "Only the prices." },
];

export function worldWhoseRunsTake(...runs: readonly RunOfWorld[]): FakeWorld {
  const world = new FakeWorld();
  const usual = world.usage;
  const left = [...runs];
  world.onRun = ({ workspace }: RunRequest) => {
    const { ending, commandsMs } = left.shift() ?? FINISHED;
    const before = world.memory.read(workspace.path, NOTES) ?? "";
    world.memory.write(workspace.path, NOTES, `${before}${LINE_OF_EACH_RUN}`);
    world.usage = { ...usual, durationMs: LIMIT_MS, ...(commandsMs === undefined ? {} : { commandsMs }) };
    return ending;
  };
  world.onReplan = () => ({ steps: SMALLER_STEPS, assumptions: [] });
  return world;
}
