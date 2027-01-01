import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_REMOTE_PASS,
  CALLS_OF_A_STEP,
} from "../testing/calls.ts";
import { PROJECT_CHECKED_AFTER_EVERY_STEP } from "../testing/checked-projects.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { TEST_POLICY, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";
import { SENDS_IN_ORDER, sendingsRecordedIn, trunkMovingAtEachPurpose } from "../testing/rounds-recorded.ts";

const ROUNDS_SENT = 3;
const REBASED = 1;
const TRUNK_READ_AFTER_ENTRY = 1;
const CALLS =
  CALLS_OF_A_STEP +
  ROUNDS_SENT * CALLS_OF_A_REMOTE_PASS +
  REBASED +
  CALLS_OF_A_LOCAL_ROUND +
  CALLS_FROM_THE_TRUNK_ON +
  TRUNK_READ_AFTER_ENTRY;

describe("the process dying at any call, in a stream whose rounds are recorded when they are sent", () => {
  it.each([
    { how: "with the key on", policy: SENDS_IN_ORDER },
    { how: "without the key", policy: TEST_POLICY },
  ])("makes the same calls $how, and dies at every one", async ({ policy }) => {
    const parts = { ...trunkMovingAtEachPurpose(), project: PROJECT_CHECKED_AFTER_EVERY_STEP, policy };
    const made = await callsIn(testApplication(parts), async (living) => {
      await plan(living, stream, oneStep);
      await runUntilIdle(living);
    });
    expect(made).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: each round is recorded once for its commit, and the stream enters as one that lived",
    async (death) => {
      const parts = {
        ...trunkMovingAtEachPurpose(),
        store: new MemoryStore(),
        project: PROJECT_CHECKED_AFTER_EVERY_STEP,
        policy: SENDS_IN_ORDER,
      };
      const { world, checks } = parts;
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await plan(dying.app, stream, oneStep);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect(await statusOf(survivor, stream)).toEqual({
        status: "merged",
        commit: world.trunk,
        trunk: { kind: "read", verdict: "green" },
      });
      const history = await historyOf(survivor, stream);
      const passed = history.flatMap(({ body }) => (body.type === "GatesPassed" ? [body.purpose] : []));
      expect(passed).toEqual(["step", "change", "integration"]);
      const recorded = sendingsRecordedIn(history);
      const commits = recorded.map(({ commit }) => commit);
      expect(commits).toEqual([...new Set(world.candidates.offered)]);
      expect(new Set(checks.judged)).toEqual(new Set(commits));
      const pairs = recorded.map(({ round, commit }) => `${round} ${commit}`);
      expect(new Set(pairs).size).toBe(pairs.length);
    },
  );
});
