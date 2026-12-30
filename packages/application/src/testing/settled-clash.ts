import type { CommitId } from "@boros/kernel";
import type { ReviewVerdict, RunRequest } from "../agent/run-contract.ts";
import { APPROVED, DONE } from "./endings.ts";
import { FakeWorld, type TestApplication } from "./fakes.ts";
import { FILE_OF_THE_STREAM } from "./newer-trunk.ts";
import { historyOf, stream } from "./requests.ts";

export const FILE_OF_THE_TRUNK_ALONE = "docs/hours.md";

export const priceOfRun = (attempt: number) => `the price of attempt ${attempt}\n`;

export function clashOnTrunk(world: FakeWorld, content = "the price of the trunk\n"): void {
  world.memory.repository.land(FILE_OF_THE_STREAM, content);
  world.memory.repository.land(FILE_OF_THE_TRUNK_ALONE, `open late: ${content}`);
}

export function worldWhoseReviewsAnswer(
  answers: readonly ((world: FakeWorld) => ReturnType<FakeWorld["onReview"]>)[],
): FakeWorld {
  const world = new FakeWorld();
  world.onRun = ({ attempt, workspace: { path } }) => {
    world.memory.write(path, FILE_OF_THE_STREAM, priceOfRun(attempt));
    return DONE;
  };
  world.onReview = () => answers[readingsIn({ world }).length - 1]?.(world) ?? APPROVED;
  return world;
}

export function approveThenClash(content?: string): (world: FakeWorld) => ReviewVerdict {
  return (world) => {
    clashOnTrunk(world, content);
    return APPROVED;
  };
}

export function readingsIn({ world }: Pick<TestApplication, "world">): RunRequest[] {
  return world.requests.filter(({ purpose }) => purpose === "review");
}

export async function changesReadIn(app: TestApplication) {
  return (await historyOf(app, stream)).flatMap(({ body }) =>
    body.type === "ReviewPassed" || body.type === "ReviewRejected" || body.type === "ReviewFailed"
      ? [body.changeRead]
      : [],
  );
}

export async function commitsAssessedIn(app: TestApplication): Promise<CommitId[]> {
  return (await historyOf(app, stream)).flatMap(({ body }) =>
    body.type === "ChangeAssessed" ? [body.head] : [],
  );
}
