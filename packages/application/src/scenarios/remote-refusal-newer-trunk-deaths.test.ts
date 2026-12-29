import { beforeAll, describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_REMOTE_PASS,
  CALLS_OF_A_REMOTE_REFUSAL,
  CALLS_OF_A_STEP,
  CALLS_OF_LOOKING_FOR_A_GUIDE,
  CALLS_THAT_LOOK_AT_THE_TRUNK,
  WORK_PUT_ON_THE_TRUNK,
} from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { basesOfRuns, runsOfSteps } from "../testing/newer-trunk.ts";
import {
  changeGreeting,
  eventsOfStream,
  PARTS_OF_SHOP,
  shopWhoseTrunk,
  type TrunkDuringWork,
} from "../testing/refused-on-newer-trunk.ts";
import { statusOf, stream } from "../testing/requests.ts";

const STEPS_LOOKED_UP = 1;
const REVIEWER_RUN = 1;
const WORKSPACE_CLEARED = 1;
const TRUNK_READ_AFTER_ENTRY = 1;
const CALLS_ON_A_TRUNK_THAT_STAYS =
  CALLS_OF_A_STEP +
  CALLS_OF_A_STEP +
  CALLS_OF_A_REMOTE_REFUSAL +
  STEPS_LOOKED_UP +
  CALLS_THAT_LOOK_AT_THE_TRUNK +
  CALLS_OF_A_STEP +
  CALLS_OF_A_REMOTE_PASS +
  CALLS_OF_LOOKING_FOR_A_GUIDE +
  REVIEWER_RUN +
  WORKSPACE_CLEARED +
  CALLS_FROM_THE_TRUNK_ON +
  TRUNK_READ_AFTER_ENTRY;
const CALLS_ON_A_TRUNK_THAT_MOVED = CALLS_ON_A_TRUNK_THAT_STAYS + WORK_PUT_ON_THE_TRUNK;

async function endOf(app: TestApplication) {
  return {
    status: await statusOf(app, stream),
    events: (await eventsOfStream(app)).map(({ type }) => type),
    bases: await basesOfRuns(app),
    told: runsOfSteps(app).map(({ brief }) => brief),
    merges: app.world.log.filter((line) => line.startsWith("merge")),
  };
}

describe.each<{ how: TrunkDuringWork; calls: number }>([
  { how: "gains a test", calls: CALLS_ON_A_TRUNK_THAT_MOVED },
  { how: "changes the same line", calls: CALLS_ON_A_TRUNK_THAT_MOVED },
  { how: "stays", calls: CALLS_ON_A_TRUNK_THAT_STAYS },
])("the process dying in work that a check at the remote refused, when the trunk $how", ({ how, calls }) => {
  let endOfOneThatLived: Awaited<ReturnType<typeof endOf>>;
  beforeAll(async () => {
    const lived = testApplication({ ...PARTS_OF_SHOP, ...shopWhoseTrunk(how) });
    await changeGreeting(lived);
    endOfOneThatLived = await endOf(lived);
  });

  it("dies at every call that the work makes: none is left out", async () => {
    const app = testApplication({ ...PARTS_OF_SHOP, ...shopWhoseTrunk(how) });
    expect(await callsIn(app, changeGreeting)).toBe(calls);
  });

  it.each(everyDeath(calls))(
    "at call $atCall, $moment it took effect: the run is told the same, and the work enters once",
    async (death) => {
      const parts = { ...PARTS_OF_SHOP, ...shopWhoseTrunk(how), store: new MemoryStore() };
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([changeGreeting(dying.app), dying.died]);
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
