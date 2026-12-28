import { type Finding, type Policy, PolicySchema } from "@boros/kernel";
import { runUntilIdle } from "../service/run.ts";
import { APPROVED } from "./endings.ts";
import { type FakeWorld, TEST_POLICY, type TestApplication } from "./fakes.ts";
import { historyOf, plan, stream, twoSteps } from "./requests.ts";

export const EVERY_CHANGE_IS_READ: Policy = PolicySchema.parse({
  ...TEST_POLICY,
  review: { fromTier: "T0" },
});

export const FILE_THAT_ENTERED = "src/routes/refunds.ts";
export const FILE_OF_THE_STREAM = `src/${stream}.ts`;
export const TEXT_FROM_ELSEWHERE = "from elsewhere\n";

export const routeNotNamed: Finding = {
  path: "docs/routes.md",
  line: 8,
  problem: "The table of routes does not name the route of refunds.",
  evidence: "main holds src/routes/refunds.ts since this change started.",
};
export const routeThatNeedsTheTrunk: Finding = { ...routeNotNamed, needsCurrentTrunk: true };
export const priceRounded: Finding = {
  path: "src/model.ts",
  problem: "The price is rounded too early.",
  evidence: "priceOf(10.05, 0.5) gives 5.03.",
};

export function letFileEnterTrunkOnce(world: FakeWorld, path: string): void {
  if (world.memory.trunkFile(path) === undefined) world.memory.repository.land(path, TEXT_FROM_ELSEWHERE);
}

export function refuseFirstReading(world: FakeWorld, findings: Finding[], entered?: string): void {
  world.onReview = ({ attempt }) => {
    if (attempt > 1) return APPROVED;
    if (entered !== undefined) letFileEnterTrunkOnce(world, entered);
    return { verdict: "reject", findings };
  };
}

export async function workOnTwoSteps(app: TestApplication): Promise<void> {
  await plan(app, stream, twoSteps);
  await runUntilIdle(app);
}

export function runsOfSteps({ world }: Pick<TestApplication, "world">) {
  return world.requests.filter(({ purpose }) => purpose === "implement");
}

export async function basesOfRuns(app: TestApplication) {
  return (await historyOf(app, stream)).flatMap(({ body }) => ("base" in body ? [body.base] : []));
}

export function replantings({ world }: Pick<TestApplication, "world">): string[] {
  return world.opened.filter((order) => order.startsWith("replant"));
}
