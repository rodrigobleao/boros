import type { CommitId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { CALLS_OF_A_PLANNING } from "../../testing/calls.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { everyDeath, mortal } from "../../testing/deaths.ts";
import {
  answerPlanning,
  ask,
  bodiesOf,
  carryingAtMost,
  firstPart,
  secondPart,
  shop,
  thirdPart,
  threeSteps,
} from "../../testing/divided.ts";
import { FakeWorld, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";

const PARTS = [firstPart, secondPart, thirdPart];

function moveTrunkWhilePlannerWorks(app: TestApplication): void {
  answerPlanning(app);
  const { onPlan } = app.world;
  app.world.onPlan = (request) => {
    app.world.memory.repository.land("maps.txt", "a map\n");
    return onPlan(request);
  };
}

async function commitsOfPlansOf(
  app: TestApplication,
  stream: typeof shop,
): Promise<(CommitId | undefined)[]> {
  return (await bodiesOf(app, stream)).flatMap((body) =>
    body.type === "StreamPlanned" ? [body.plannedOn] : [],
  );
}

describe("the commit of the trunk that a plan says it was made on", () => {
  it("is the one that the planner read, not the one the trunk moved to while the planner worked", async () => {
    const app = testApplication({});
    const read = app.world.trunk;
    let trunkOnceMoved: CommitId | undefined;
    moveTrunkWhilePlannerWorks(app);
    app.world.onRun = () => {
      trunkOnceMoved ??= app.world.trunk;
      return { kind: "succeeded", summary: "done" };
    };
    await ask(app, shop);
    await runUntilIdle(app);

    expect(trunkOnceMoved).toBeDefined();
    expect(trunkOnceMoved).not.toBe(read);
    expect(await commitsOfPlansOf(app, shop)).toEqual([read]);
  });

  it("is said by each part of a divided plan too, though the trunk moved with every part before it", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    const read = app.world.trunk;
    moveTrunkWhilePlannerWorks(app);
    await ask(app, shop);
    await runUntilIdle(app);

    for (const stream of [shop, ...PARTS]) expect(await commitsOfPlansOf(app, stream)).toEqual([read]);
  });

  it("is said neither of a plan that its owner brought nor of the parts it is divided into", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    await ask(app, shop, { steps: threeSteps });
    await runUntilIdle(app);

    for (const stream of [shop, ...PARTS]) {
      expect((await bodiesOf(app, stream))[0]).toMatchObject({ type: "StreamPlanned" });
      expect((await bodiesOf(app, stream))[0]).not.toHaveProperty("plannedOn");
    }
  });

  it.each(everyDeath(CALLS_OF_A_PLANNING))(
    "is the same when the process dies at call $atCall of the planning, $moment it took effect",
    async (death) => {
      const parts = { store: new MemoryStore(), world: new FakeWorld(), policy: carryingAtMost(1) };
      const read = parts.world.trunk;
      const first = testApplication({ ...parts, ids: sequentialIds("first") });
      moveTrunkWhilePlannerWorks(first);
      const dying = mortal(first, death);
      await ask(dying.app, shop);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();
      expect(await commitsOfPlansOf(first, shop)).toEqual([]);

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect(parts.world.requests.filter(({ purpose }) => purpose === "plan")).toHaveLength(1);
      for (const stream of [shop, ...PARTS]) expect(await commitsOfPlansOf(survivor, stream)).toEqual([read]);
    },
  );
});
