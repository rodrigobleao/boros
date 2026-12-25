import { describe, expect, it } from "vitest";
import { runUntilIdle } from "./run.ts";
import { sequentialIds } from "./testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "./testing/deaths.ts";
import { FakeWorld, type TestApplication, testApplication } from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "./testing/requests.ts";
import {
  changeOfNamedTier,
  READ_AGAIN_POLICY,
  secondReadingsAskedOf,
  secondVerdictsIn,
} from "./testing/second-readings.ts";

const CALLS_OF_CHANGE_REVIEWED_AND_READ_AGAIN = 11;

async function work(app: TestApplication): Promise<void> {
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
}

function readAgainWorld(): FakeWorld {
  const world = new FakeWorld();
  world.onChange = changeOfNamedTier;
  return world;
}

describe("the process dying at any call, with a change that is read again after the trunk", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const app = testApplication({ world: readAgainWorld(), policy: READ_AGAIN_POLICY });
    expect(await callsIn(app, work)).toBe(CALLS_OF_CHANGE_REVIEWED_AND_READ_AGAIN);
  });

  it.each(everyDeath(CALLS_OF_CHANGE_REVIEWED_AND_READ_AGAIN))(
    "at call $atCall, $moment it took effect: a new process ends with one reading and one notice",
    async (death) => {
      const store = new MemoryStore();
      const world = readAgainWorld();
      const parts = { store, world, policy: READ_AGAIN_POLICY };
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([work(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect(await statusOf(survivor, stream)).toEqual({
        status: "merged",
        commit: world.trunk,
        trunk: { kind: "asked", reading: 1 },
      });
      const history = await historyOf(survivor, stream);
      expect(history.filter(({ body }) => body.type === "SecondReadingAsked")).toHaveLength(1);
      expect(secondVerdictsIn(history)).toEqual([{ kind: "no_defect_found" }]);
      expect(secondReadingsAskedOf(survivor)).toHaveLength(1);
      expect(new Set(world.notices.map((notice) => notice.id)).size).toBe(1);
    },
  );
});
