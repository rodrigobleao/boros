import type { GateRequest, Workspaces } from "../ports.ts";
import { ProjectConfigSchema } from "../project/project.ts";
import { TEST_PROJECT, type TestApplication } from "./fakes.ts";

export const REHEARSED = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  setup: [{ name: "install", command: ["pnpm", "install"] }],
  gates: [
    { name: "lint", command: ["pnpm", "lint"] },
    { name: "tests", command: ["pnpm", "test"] },
  ],
  environment: { STORE_DIR: "/caches/store" },
});

export const REHEARSED_IN_CONTAINER = ProjectConfigSchema.parse({
  ...REHEARSED,
  container: { image: "shop-checks:3" },
});

export const BOTH_WAYS_TO_HOLD_GATES = [
  { held: "in the workspace", project: REHEARSED },
  { held: "in a container", project: REHEARSED_IN_CONTAINER },
];

export const NOTHING_LEFT = { kind: "nothing_left" } as const;

export function namesOfGatesIn(request: GateRequest | undefined): string[] {
  return (request?.gates ?? []).map(({ name }) => name);
}

export function hasWorkspace(workspaces: Workspaces, stream: GateRequest["ref"]["stream"]): Promise<boolean> {
  return workspaces.locate(TEST_PROJECT, stream).then(
    () => true,
    () => false,
  );
}

export async function leftByRehearsalsIn({ world }: TestApplication): Promise<string[]> {
  const left: string[] = [...world.answered.placesKept()];
  for (const { ref } of world.rounds) {
    if (await hasWorkspace(world, ref.stream)) left.push(`the workspace of ${ref.stream}`);
  }
  const prepared = world.opened.map((line) => `memory://${line.slice(line.indexOf(" ") + 1)}`);
  const folders = prepared.flatMap((folder) => [folder, `${folder}/tree`]);
  const underWay = (await world.list()).map(({ ref }) => `under way: ${ref.id}`);
  return [...left, ...folders.filter((folder) => world.memory.filesIn(folder)), ...underWay];
}
