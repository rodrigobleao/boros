import type { GateOutcome } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_REMOTE_PASS,
  CALLS_OF_A_REMOTE_REFUSAL,
  CALLS_OF_A_STEP,
  CALLS_OF_LOOKING_FOR_A_GUIDE,
  CALLS_THAT_LOOK_AT_THE_TRUNK,
  CALLS_THAT_TRY_A_MEND_HERE,
} from "../testing/calls.ts";
import { ChecksWithTrunkReadApart } from "../testing/checked-projects.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { FakeWorld, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { REFUSED_OVER_ONE_LINE, SHORT_MENDS_LET_IN, workOnStream } from "../testing/owed-rounds.ts";
import { historyOf, statusOf, stream } from "../testing/requests.ts";
import { mendWithTestsAlone, PROJECT_WITH_SHORT_MENDS } from "../testing/short-mends.ts";

const WORKSPACE_CLEARED = 1;
const REVIEWER_RUN = 1;
const CALLS_OF_A_REVIEW = WORKSPACE_CLEARED + CALLS_OF_LOOKING_FOR_A_GUIDE + REVIEWER_RUN;
const COMPARED_WITH_APPROVED_CHANGE = 1;
const PASSED_FILES_LOOKED_UP = 1;
const TRUNK_READ_AFTER_ENTRY = 1;
const ROUND_ANSWERED_AS_OWED = PASSED_FILES_LOOKED_UP + 1;
const CALLS_OF_AN_ENTRY = PASSED_FILES_LOOKED_UP + CALLS_FROM_THE_TRUNK_ON + TRUNK_READ_AFTER_ENTRY;
const CALLS_OF_A_REFUSED_STEP = CALLS_OF_A_STEP + CALLS_OF_A_REMOTE_REFUSAL;
const CALLS_UP_TO_THE_TRUNK =
  CALLS_OF_A_REFUSED_STEP + CALLS_OF_A_STEP + CALLS_THAT_TRY_A_MEND_HERE + CALLS_OF_A_REVIEW;

type Outside = { readonly world: FakeWorld; readonly checks: ChecksWithTrunkReadApart };

type Life = {
  readonly of: string;
  readonly calls: number;
  readonly judged: number;
  readonly isRefusedWhenOwed?: true;
  readonly doesTrunkMove?: true;
};

const lives: readonly Life[] = [
  {
    of: "pays it on a trunk that stands still",
    calls: CALLS_UP_TO_THE_TRUNK + ROUND_ANSWERED_AS_OWED + CALLS_OF_A_REMOTE_PASS + CALLS_OF_AN_ENTRY,
    judged: 2,
  },
  {
    of: "pays it on top of a trunk that moved",
    calls:
      CALLS_UP_TO_THE_TRUNK +
      ROUND_ANSWERED_AS_OWED +
      CALLS_OF_A_LOCAL_ROUND +
      CALLS_OF_A_REMOTE_PASS +
      CALLS_OF_AN_ENTRY,
    judged: 2,
    doesTrunkMove: true,
  },
  {
    of: "is refused in it, and mended the whole way",
    calls:
      CALLS_UP_TO_THE_TRUNK +
      ROUND_ANSWERED_AS_OWED +
      CALLS_OF_A_REMOTE_REFUSAL +
      CALLS_THAT_LOOK_AT_THE_TRUNK +
      CALLS_OF_A_STEP +
      CALLS_OF_A_REMOTE_PASS +
      COMPARED_WITH_APPROVED_CHANGE +
      CALLS_OF_A_REVIEW +
      CALLS_OF_AN_ENTRY,
    judged: 3,
    isRefusedWhenOwed: true,
  },
];

function playedOutside({ isRefusedWhenOwed, doesTrunkMove }: Life): Outside {
  const outside = { world: new FakeWorld(), checks: new ChecksWithTrunkReadApart() };
  const { world, checks } = outside;
  const { repository } = world.memory;
  mendWithTestsAlone(world);
  const refusals = isRefusedWhenOwed ? 2 : 1;
  checks.onChecks = (commit): GateOutcome =>
    [...new Set(checks.judged)].indexOf(commit) < refusals ? REFUSED_OVER_ONE_LINE : { kind: "passed" };
  const { onReview } = world;
  world.onReview = (request) => {
    if (doesTrunkMove && repository.trunk === FakeWorld.commit(0))
      repository.land("notes.txt", "from elsewhere\n");
    return onReview(request);
  };
  return outside;
}

const DECIDED = { project: PROJECT_WITH_SHORT_MENDS, policy: SHORT_MENDS_LET_IN };

describe.each(lives)("the process dying at any call, in a stream that owes its round and $of", (life) => {
  const { calls, judged, isRefusedWhenOwed } = life;

  it("dies at every call that the work makes: none is left out", async () => {
    const store = new MemoryStore();
    const made = await callsIn(testApplication({ ...playedOutside(life), ...DECIDED, store }), workOnStream);
    expect(made).toBe(calls);
  });

  it.each(everyDeath(calls))(
    "at call $atCall, $moment it took effect: a new process has the files that enter pass there, and asks about no other",
    async (death) => {
      const parts = { ...playedOutside(life), ...DECIDED, store: new MemoryStore() };
      const { world, checks } = parts;
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([workOnStream(dying.app), dying.died]);
      await dying.atRest();
      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect(await statusOf(survivor, stream)).toMatchObject({ status: "merged", commit: world.trunk });
      expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
      expect(new Set(checks.judged).size).toBe(judged);
      const passed = checks.judged.at(-1);
      if (passed === undefined) throw new Error("Nothing was judged.");
      const { repository } = world.memory;
      expect(repository.filesOf(passed)).toEqual(repository.filesOf(world.trunk));
      const ways = (await historyOf(survivor, stream)).flatMap(({ body }) =>
        body.type === "MendWent" ? [body.way] : [],
      );
      const wayOfRoundOwed = { kind: "whole", why: { kind: "round_owed" } };
      expect(ways).toEqual([{ kind: "short" }, ...(isRefusedWhenOwed ? [wayOfRoundOwed] : [])]);
    },
  );
});
