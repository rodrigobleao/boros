import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_REMOTE_PASS,
  CALLS_OF_A_REMOTE_REFUSAL,
  CALLS_OF_A_STEP,
  CALLS_OF_LOOKING_FOR_A_GUIDE,
  CALLS_THAT_TRY_A_MEND_HERE,
  FILES_OF_MEND_READ,
} from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { SHORT_MENDS_LET_IN, workOnStream } from "../testing/owed-rounds.ts";
import { historyOf, statusOf, stream } from "../testing/requests.ts";
import { type MendTried, waysOfMendsIn, wentWhole, worldWhereMend } from "../testing/shop-with-short-mend.ts";
import { PROJECT_WITH_SHORT_MENDS, TEST_OF_MEND } from "../testing/short-mends.ts";

const EVIDENCE_READ = 1;
const WORKSPACE_CLEARED = 1;
const REVIEWER_RUN = 1;
const PASSED_FILES_LOOKED_UP_AT_BOTH_ORDERS_TO_ENTER = 2;
const TRUNK_ANSWERED_THAT_A_ROUND_IS_OWED = 1;
const TRUNK_READ_AFTER_ENTRY = 1;
const CALLS_BEFORE_THE_MEND_IS_TRIED = CALLS_OF_A_STEP + CALLS_OF_A_REMOTE_REFUSAL + CALLS_OF_A_STEP;
const CALLS_OF_REVIEW_AND_ENTRY =
  WORKSPACE_CLEARED +
  CALLS_OF_LOOKING_FOR_A_GUIDE +
  REVIEWER_RUN +
  CALLS_OF_A_REMOTE_PASS +
  CALLS_FROM_THE_TRUNK_ON +
  TRUNK_READ_AFTER_ENTRY;

type Life = MendTried & {
  readonly of: string;
  readonly calls: number;
  readonly way: object;
  readonly timesCommandRan: number;
};

const lives: readonly Life[] = [
  {
    of: "goes short",
    calls:
      CALLS_THAT_TRY_A_MEND_HERE +
      PASSED_FILES_LOOKED_UP_AT_BOTH_ORDERS_TO_ENTER +
      TRUNK_ANSWERED_THAT_A_ROUND_IS_OWED,
    way: { kind: "short" },
    timesCommandRan: 1,
  },
  {
    of: "touched the code",
    calls: FILES_OF_MEND_READ,
    way: wentWhole("not_only_tests"),
    timesCommandRan: 0,
    leaves: ({ memory }, { workspace }) => memory.write(workspace.path, TEST_OF_MEND, "expects the round\n"),
  },
  {
    of: "leaves a wrong change unnoticed",
    calls: CALLS_THAT_TRY_A_MEND_HERE + EVIDENCE_READ,
    way: wentWhole("still_unnoticed"),
    timesCommandRan: 1,
    ends: { kind: "refused", printed: "1 went unnoticed." },
  },
  {
    of: "cannot be tried here",
    calls: CALLS_THAT_TRY_A_MEND_HERE + EVIDENCE_READ,
    way: wentWhole("could_not_be_tried"),
    timesCommandRan: 1,
    ends: { kind: "refused", printed: "A test fails.", exitCode: 2 },
  },
];

describe.each(lives)("the process dying at any call, in a stream whose short mend $of", (life) => {
  const calls = CALLS_BEFORE_THE_MEND_IS_TRIED + life.calls + CALLS_OF_REVIEW_AND_ENTRY;
  const partsOfLife = () => ({
    ...worldWhereMend(life),
    project: PROJECT_WITH_SHORT_MENDS,
    policy: SHORT_MENDS_LET_IN,
    store: new MemoryStore(),
  });

  it("dies at every call that the work makes: none is left out", async () => {
    expect(await callsIn(testApplication(partsOfLife()), workOnStream)).toBe(calls);
  });

  it.each(everyDeath(calls))(
    "at call $atCall, $moment it took effect: a new process says the same of the mend, and makes the wrong changes no second time",
    async (death) => {
      const parts = partsOfLife();
      const { world, checks, wrongChangesSeen } = parts;
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([workOnStream(dying.app), dying.died]);
      await dying.atRest();
      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect(await statusOf(survivor, stream)).toMatchObject({ status: "merged", commit: world.trunk });
      expect(waysOfMendsIn(await historyOf(survivor, stream))).toEqual([life.way]);
      expect(wrongChangesSeen).toHaveLength(life.timesCommandRan);
      expect(new Set(checks.judged).size).toBe(2);
      expect(checks.judged.at(-1)).toBe(world.trunk);
      expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
    },
  );
});
