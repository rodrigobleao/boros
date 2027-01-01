import { type Instant, InstantSchema, MS_PER_SECOND } from "@boros/kernel";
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
import { kindsInLogOf } from "../testing/entry-line.ts";
import type { TestApplication } from "../testing/fakes.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { oneStep, plan, statusOf, stream } from "../testing/requests.ts";
import {
  CALL_WITHOUT_ANSWER,
  readPendingEffects,
  type StageOfWait,
  shopAtSilentForge,
} from "../testing/silent-forge.ts";

const SECONDS_OF_SILENT_READS = [0, 15, 30];
const SILENCE_MS = 60 * MS_PER_SECOND;
const STAGES: readonly StageOfWait[] = ["work", "entry", "trunk"];

const READ_OF_THE_FORGE = 1;
const REBASED = 1;
const CALLS_OF_A_SILENT_READ = CALLS_UP_TO_THE_OFFER + READ_OF_THE_FORGE;
const CALLS_OF_A_LIFE =
  CALLS_OF_A_STEP +
  SECONDS_OF_SILENT_READS.length * CALLS_OF_A_SILENT_READ +
  CALLS_OF_A_REMOTE_PASS +
  REBASED +
  CALLS_OF_A_LOCAL_ROUND +
  SECONDS_OF_SILENT_READS.length * CALLS_OF_A_SILENT_READ +
  CALLS_OF_A_REMOTE_PASS +
  CALLS_FROM_THE_TRUNK_ON +
  SECONDS_OF_SILENT_READS.length * READ_OF_THE_FORGE +
  READ_OF_THE_FORGE;

const LOG_OF_ONE_THAT_LIVED = [
  ...["StreamPlanned", "RunStarted", "RunSucceeded", "GatesPassed", "StepSealed"],
  ...["ChecksAwaited", "GatesPassed", "ChangeAssessed"],
  ...["StreamRebased", "ChecksAwaited", "GatesPassed", "StreamMerged", "TrunkPassed"],
];

function shopSilentAtEachStage() {
  const shop = shopAtSilentForge({ doesTrunkMove: true });
  const { checks, clock } = shop;
  const silentSince = new Map<StageOfWait, Instant>();
  checks.failureAt = (stage) => {
    const since = silentSince.get(stage) ?? clock.now();
    silentSince.set(stage, since);
    return clock.now() < InstantSchema.parse(since + SILENCE_MS)
      ? new ForgeGaveNoAnswer(CALL_WITHOUT_ANSWER)
      : undefined;
  };
  const secondsOfReadsAt = (asked: StageOfWait) => {
    const reads = checks.failedReads.filter(({ stage }) => stage === asked);
    const seconds = reads.map(({ at }) => (at - (silentSince.get(asked) ?? 0)) / MS_PER_SECOND);
    return [...new Set(seconds)];
  };
  return { ...shop, secondsOfReadsAt };
}

describe("the process dying while the forge gives a change no answer, in each of its waits", () => {
  const live = (shop: ReturnType<typeof shopSilentAtEachStage>) => async (app: TestApplication) => {
    await plan(app, stream, oneStep);
    await runPastPauses(app, shop.clock);
  };

  it("dies at every call that the work makes: none is left out", async () => {
    const shop = shopSilentAtEachStage();
    expect(await callsIn(shop.app, live(shop))).toBe(CALLS_OF_A_LIFE);
    expect(await kindsInLogOf(shop.app, stream)).toEqual(LOG_OF_ONE_THAT_LIVED);
  });

  it.each(everyDeath(CALLS_OF_A_LIFE))(
    "at call $atCall, $moment it took effect: a new process goes on with the pauses of the kept silence, and ends as one that lived",
    async (death) => {
      const shop = shopSilentAtEachStage();
      const { app, clock, checks, world, secondsOfReadsAt } = shop;
      const dying = mortal(app, death);
      await Promise.race([live(shop)(dying.app), dying.died]);
      await dying.atRest();
      const survivor = shop.startBoros("second");
      await runPastPauses(survivor, clock);

      for (const stage of STAGES) expect(secondsOfReadsAt(stage)).toEqual(SECONDS_OF_SILENT_READS);
      expect(await kindsInLogOf(survivor, stream)).toEqual(LOG_OF_ONE_THAT_LIVED);
      expect(await statusOf(survivor, stream)).toMatchObject({
        status: "merged",
        trunk: { verdict: "green" },
      });
      expect(new Set(world.candidates.offered).size).toBe(2);
      expect(new Set(checks.judged)).toEqual(new Set([...world.candidates.offered, world.trunk]));
      expect(await readPendingEffects(survivor)).toEqual([]);
    },
  );
});
