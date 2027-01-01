import { describe, expect, it } from "vitest";
import { ForgeGaveNoAnswer } from "../gates/remote-checks.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_REMOTE_PASS,
  CALLS_OF_A_STEP,
  CALLS_UP_TO_THE_OFFER,
} from "../testing/calls.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import type { TestApplication } from "../testing/fakes.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { oneStep, plan, statusOf, stream } from "../testing/requests.ts";
import { recordRoundsReceived } from "../testing/rounds-received.ts";
import { CALL_WITHOUT_ANSWER, shopAtSilentForge } from "../testing/silent-forge.ts";

const SILENT_READS_OF_THE_CHANGE = 2;
const READ_OF_THE_FORGE = 1;
const REBASED = 1;
const CALLS_OF_A_LIFE =
  CALLS_OF_A_STEP +
  SILENT_READS_OF_THE_CHANGE * (CALLS_UP_TO_THE_OFFER + READ_OF_THE_FORGE) +
  CALLS_OF_A_REMOTE_PASS +
  REBASED +
  CALLS_OF_A_LOCAL_ROUND +
  CALLS_OF_A_REMOTE_PASS +
  CALLS_FROM_THE_TRUNK_ON +
  READ_OF_THE_FORGE;

function shopWithTrunkThatMoves() {
  const shop = shopAtSilentForge();
  const { world, checks } = shop;
  checks.failureAt = (stage) => {
    const reads = checks.failedReads.length;
    if (stage !== "work" || reads === SILENT_READS_OF_THE_CHANGE) return undefined;
    const notes = `notes-${reads}.txt`;
    if (world.memory.trunkFile(notes) === undefined) world.memory.repository.land(notes, "from elsewhere\n");
    return new ForgeGaveNoAnswer(CALL_WITHOUT_ANSWER);
  };
  return { ...shop, received: recordRoundsReceived(shop) };
}

describe("the process dying while a round is awaited and the trunk moves", () => {
  const live = (shop: ReturnType<typeof shopWithTrunkThatMoves>) => async (app: TestApplication) => {
    await plan(app, stream, oneStep);
    await runPastPauses(app, shop.clock);
  };

  it("dies at every call that the work makes: none is left out", async () => {
    const shop = shopWithTrunkThatMoves();
    expect(await callsIn(shop.app, live(shop))).toBe(CALLS_OF_A_LIFE);
    expect([...shop.received.values()].map((commits) => commits.size)).toEqual([1, 1]);
  });

  it.each(everyDeath(CALLS_OF_A_LIFE))(
    "at call $atCall, $moment it took effect: a new process sends no second commit for a round, though the trunk moved once more",
    async (death) => {
      const shop = shopWithTrunkThatMoves();
      const { app, clock, world, received } = shop;
      const dying = mortal(app, death);
      await Promise.race([live(shop)(dying.app), dying.died]);
      await dying.atRest();
      world.memory.repository.land("after-the-death.txt", "from elsewhere\n");
      const survivor = shop.startBoros("second");
      await runPastPauses(survivor, clock);

      expect((await statusOf(survivor, stream)).status).toBe("merged");
      expect(received.size).toBeGreaterThan(0);
      for (const commits of received.values()) expect(commits.size).toBe(1);
    },
  );
});
