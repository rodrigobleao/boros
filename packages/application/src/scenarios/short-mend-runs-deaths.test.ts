import { beforeAll, describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_REMOTE_PASS,
  CALLS_OF_A_REMOTE_REFUSAL,
  CALLS_OF_A_STEP,
  CALLS_OF_LOOKING_FOR_A_GUIDE,
  CALLS_THAT_COMPARE_WITH_PASSED_FILES,
  FILES_OF_MEND_READ,
} from "../testing/calls.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../testing/checked-projects.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { basesOfRuns, replantings, runsOfSteps } from "../testing/newer-trunk.ts";
import { changeGreeting, eventsOfStream } from "../testing/refused-on-newer-trunk.ts";
import { SHORT_MENDS_OF_TWO_LINES, shopRefusedOverLines } from "../testing/refused-over-lines.ts";
import { statusOf, stream } from "../testing/requests.ts";

const STEPS_LOOKED_UP = 1;
const WORKSPACE_CLEARED = 1;
const REVIEWER_RUN = 1;
const TRUNK_READ_AFTER_ENTRY = 1;
const PUT_ON_TOP_OF_THE_TRUNK = 1;
const CALLS =
  CALLS_OF_A_STEP +
  CALLS_OF_A_STEP +
  CALLS_OF_A_REMOTE_REFUSAL +
  STEPS_LOOKED_UP +
  CALLS_OF_A_STEP +
  FILES_OF_MEND_READ +
  CALLS_OF_A_REMOTE_PASS +
  CALLS_OF_LOOKING_FOR_A_GUIDE +
  REVIEWER_RUN +
  WORKSPACE_CLEARED +
  PUT_ON_TOP_OF_THE_TRUNK +
  CALLS_OF_A_LOCAL_ROUND +
  CALLS_THAT_COMPARE_WITH_PASSED_FILES +
  CALLS_FROM_THE_TRUNK_ON +
  TRUNK_READ_AFTER_ENTRY;

const partsOfLife = () => ({
  ...shopRefusedOverLines("moves"),
  project: PROJECT_CHECKED_ONCE_WHOLE,
  policy: SHORT_MENDS_OF_TWO_LINES,
  store: new MemoryStore(),
});

async function endOf(app: TestApplication) {
  return {
    status: await statusOf(app, stream),
    events: (await eventsOfStream(app)).map(({ type }) => type),
    bases: await basesOfRuns(app),
    told: runsOfSteps(app).map(({ brief }) => brief),
    replantings: replantings(app),
  };
}

describe("the process dying in work that is mended over few lines, when the trunk moved since", () => {
  let endOfOneThatLived: Awaited<ReturnType<typeof endOf>>;
  beforeAll(async () => {
    const lived = testApplication(partsOfLife());
    await changeGreeting(lived);
    endOfOneThatLived = await endOf(lived);
  });

  it("dies at every call that the work makes: none is left out", async () => {
    expect(await callsIn(testApplication(partsOfLife()), changeGreeting)).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: the run is told the same lines, in a folder that stays where it was",
    async (death) => {
      const parts = partsOfLife();
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([changeGreeting(dying.app), dying.died]);
      await dying.atRest();
      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      const ended = await endOf(survivor);
      expect(ended).toEqual(endOfOneThatLived);
      expect(ended.status.status).toBe("merged");
      expect(ended.replantings).toEqual([]);
      expect(ended.told).toHaveLength(3);
      expect(ended.told[2]?.opening).toContain("- src/page.ts, line 8: `case` left out");
    },
  );
});
