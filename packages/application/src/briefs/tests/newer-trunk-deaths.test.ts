import type { Finding } from "@boros/kernel";
import { beforeAll, describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_STEP,
  CALLS_OF_LOOKING_FOR_A_GUIDE,
} from "../../testing/calls.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { FakeWorld, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import {
  basesOfRuns,
  EVERY_CHANGE_IS_READ,
  FILE_OF_THE_STREAM,
  FILE_THAT_ENTERED,
  priceRounded,
  refuseFirstReading,
  routeNotNamed,
  routeThatNeedsTheTrunk,
  runsOfSteps,
  workOnTwoSteps,
} from "../../testing/newer-trunk.ts";
import { historyOf, statusOf, stream } from "../../testing/requests.ts";

const REVIEWER_RUN = 1;
const WORKSPACE_CLEARED = 1;
const CALLS_OF_A_REVIEW = CALLS_OF_LOOKING_FOR_A_GUIDE + REVIEWER_RUN + WORKSPACE_CLEARED;
const CALLS_WITH_A_PLAIN_REFUSAL =
  CALLS_OF_A_STEP + CALLS_OF_A_STEP + CALLS_OF_A_REVIEW + CALLS_OF_A_STEP + CALLS_OF_A_REVIEW;

const TRUNK_READ = 1;
const TRUNK_UNDER_WORK_ASKED = 1;
const WORK_PUT_ON_TRUNK = 1;
const TRUNK_UNDER_WORK_ASKED_FOR_THE_BRIEF = 1;
const CALLS_THAT_LOOK_AT_THE_TRUNK =
  TRUNK_READ + TRUNK_UNDER_WORK_ASKED + TRUNK_UNDER_WORK_ASKED_FOR_THE_BRIEF;
const CALLS_TO_THE_END =
  CALLS_WITH_A_PLAIN_REFUSAL + CALLS_THAT_LOOK_AT_THE_TRUNK + WORK_PUT_ON_TRUNK + CALLS_FROM_THE_TRUNK_ON;
const STREAM_REBASED = 1;
const CALLS_WHEN_THE_STREAM_IS_REBASED = STREAM_REBASED + CALLS_OF_A_LOCAL_ROUND;

const REFUSED = [routeThatNeedsTheTrunk, priceRounded];

function worldWhereEnters(entered: string | undefined, findings: Finding[] = REFUSED): FakeWorld {
  const world = new FakeWorld();
  refuseFirstReading(world, findings, entered);
  return world;
}

function callsWith(world: FakeWorld): Promise<number> {
  return callsIn(testApplication({ world, policy: EVERY_CHANGE_IS_READ }), workOnTwoSteps);
}

async function endOf(app: TestApplication) {
  return {
    status: await statusOf(app, stream),
    events: (await historyOf(app, stream)).map(({ body }) => body.type),
    bases: await basesOfRuns(app),
    told: runsOfSteps(app).map(({ brief }) => brief),
    merges: app.world.log.filter((line) => line.startsWith("merge")),
  };
}

describe("the calls of a run that answers a review", () => {
  it.each([FILE_THAT_ENTERED, FILE_OF_THE_STREAM])(
    "are all died at below, when %s entered the trunk since the work was checked",
    async (entered) => {
      expect(await callsWith(worldWhereEnters(entered))).toBe(CALLS_TO_THE_END);
    },
  );

  it("ask what the trunk is and what is under the work, and no more, when the trunk did not move", async () => {
    expect(await callsWith(worldWhereEnters(undefined))).toBe(
      CALLS_WITH_A_PLAIN_REFUSAL + CALLS_THAT_LOOK_AT_THE_TRUNK + CALLS_FROM_THE_TRUNK_ON,
    );
  });

  it("are those of any other run when no finding needs the trunk, whether it moved or not", async () => {
    const plain = [routeNotNamed, priceRounded];
    expect(await callsWith(worldWhereEnters(undefined, plain))).toBe(
      CALLS_WITH_A_PLAIN_REFUSAL + CALLS_FROM_THE_TRUNK_ON,
    );
    expect(await callsWith(worldWhereEnters(FILE_THAT_ENTERED, plain))).toBe(
      CALLS_WITH_A_PLAIN_REFUSAL + CALLS_WHEN_THE_STREAM_IS_REBASED + CALLS_FROM_THE_TRUNK_ON,
    );
  });
});

describe.each([
  ["the trunk gained a file", FILE_THAT_ENTERED],
  ["the trunk changed the same lines", FILE_OF_THE_STREAM],
])("the process dying in work that a review refused, when %s", (_what, entered) => {
  let endOfOneThatLived: Awaited<ReturnType<typeof endOf>>;
  beforeAll(async () => {
    const lived = testApplication({ world: worldWhereEnters(entered), policy: EVERY_CHANGE_IS_READ });
    await workOnTwoSteps(lived);
    endOfOneThatLived = await endOf(lived);
  });

  it.each(everyDeath(CALLS_TO_THE_END))(
    "at call $atCall, $moment it took effect: the run is told the same, and the work enters once",
    async (death) => {
      const parts = {
        store: new MemoryStore(),
        world: worldWhereEnters(entered),
        policy: EVERY_CHANGE_IS_READ,
      };
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([workOnTwoSteps(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      const ended = await endOf(survivor);
      expect(ended).toEqual(endOfOneThatLived);
      expect(ended.status.status).toBe("merged");
      expect(ended.merges).toEqual(["merge stream-1"]);
      expect(ended.told).toHaveLength(3);
    },
  );
});
