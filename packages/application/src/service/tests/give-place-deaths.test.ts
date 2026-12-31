import { describe, expect, it } from "vitest";
import { stopStrays } from "../../agent/work.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_RUN,
  CALLS_OF_A_STEP,
  CALLS_OF_LOOKING_FOR_A_GUIDE,
  TRUNK_COMMIT_ASKED,
} from "../../testing/calls.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { FakeWorld, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { REVIEW, RUN } from "../../testing/invalid-requests.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { statusOf, stream, until } from "../../testing/requests.ts";
import {
  type FirstSession,
  givePlace,
  HALF_DONE,
  holdFirstSession,
  placeGivenIn,
  typesOf,
} from "../../testing/sessions-at-work.ts";
import { runUntilIdle } from "../run.ts";

const CALLS_OF_A_RUN_WITH_NO_REPORT = CALLS_OF_A_RUN - TRUNK_COMMIT_ASKED;
const SETUP_ENDED = 1;
const SESSION_ENDED = 1;
const REVIEWER_RUN = 1;
const WORKSPACE_CLEARED = 1;
const CALLS_OF_A_REVIEW = CALLS_OF_LOOKING_FOR_A_GUIDE + REVIEWER_RUN + WORKSPACE_CLEARED;

const SESSIONS = [
  {
    ...RUN,
    listens: true,
    calls: CALLS_OF_A_RUN + SETUP_ENDED + SESSION_ENDED + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON,
  },
  {
    ...RUN,
    listens: false,
    calls:
      CALLS_OF_A_RUN_WITH_NO_REPORT + SETUP_ENDED + SESSION_ENDED + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON,
  },
  {
    ...REVIEW,
    listens: true,
    calls: CALLS_OF_A_STEP + CALLS_OF_A_REVIEW + SESSION_ENDED + CALLS_OF_A_REVIEW + CALLS_FROM_THE_TRUNK_ON,
  },
] as const;

type Bench = (typeof SESSIONS)[number];

function benchOf({ policy, purpose, listens }: Bench) {
  const world = new FakeWorld();
  world.listens = listens;
  return { parts: { store: new MemoryStore(), world, policy }, session: holdFirstSession(world, purpose) };
}

async function givePlaceOnceAtWork(app: TestApplication, { isAtWork }: FirstSession): Promise<void> {
  const working = runUntilIdle(app);
  await until(async () => (await isAtWork()) || (await statusOf(app, stream)).status === "merged");
  if (await isAtWork()) await givePlace(app);
  await working;
}

describe.each(SESSIONS)(
  "the process dying while a $work gives its place, whose session says a last word: $listens",
  (bench) => {
    const work = (session: FirstSession) => async (app: TestApplication) => {
      await bench.start(app);
      await givePlaceOnceAtWork(app, session);
    };

    it("dies at every call that the work makes: none is left out", async () => {
      const { parts, session } = benchOf(bench);
      expect(await callsIn(testApplication(parts), work(session))).toBe(bench.calls);
    });

    it.each(everyDeath(bench.calls))(
      "at call $atCall, $moment it took effect: the next one ends with one session at a time, the same attempt and the work in the folder",
      async (death) => {
        const { parts, session } = benchOf(bench);
        const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
        await Promise.race([work(session)(dying.app), dying.died]);
        if (!(await session.isAtWork())) await dying.atRest();

        const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
        const isGivingPlace = (await typesOf(survivor)).at(-1) === "StreamGivingPlace";
        await stopStrays(survivor);
        if (isGivingPlace) expect(await session.isAtWork()).toBe(false);
        await givePlaceOnceAtWork(survivor, session);

        expect((await statusOf(survivor, stream)).status).toBe("merged");
        expect(session.mostAtOnce()).toBe(1);
        expect(new Set(parts.world.requests.map(({ step, attempt }) => `${step} ${attempt}`)).size).toBe(1);
        const types = await typesOf(survivor);
        expect(types.filter((type) => type === "StreamGivingPlace")).toHaveLength(1);
        expect(types.filter((type) => type === "PlaceGiven")).toHaveLength(1);
        expect(types.filter((type) => /Failed|Parked|Retry|CouldNotRun/.test(type))).toEqual([]);
        expect(parts.world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
        if (bench.purpose === "implement") expect(parts.world.memory.trunkFile(HALF_DONE)).toBe("half\n");
      },
    );
  },
);

describe("a boros that starts and finds a stream told to give its place", () => {
  it("keeps the work of a run that was ended without a report when boros died before it heard so", async () => {
    const [, unheard] = SESSIONS;
    const { parts, session } = benchOf(unheard);
    const endOfSession = CALLS_OF_A_RUN_WITH_NO_REPORT + SETUP_ENDED + SESSION_ENDED;
    const dying = mortal(testApplication(parts), { atCall: endOfSession, moment: "after" });
    await unheard.start(dying.app);
    await Promise.race([givePlaceOnceAtWork(dying.app, session), dying.died]);
    expect((await typesOf(testApplication(parts))).at(-1)).toBe("StreamGivingPlace");

    const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
    await stopStrays(survivor);
    await runUntilIdle(survivor);
    expect(await placeGivenIn(survivor)).toMatchObject({ agentBegan: true, usage: { notKnown: true } });
    expect(parts.world.opened).toEqual(["prepare stream-1", "reopen stream-1"]);
    expect(parts.world.memory.trunkFile(HALF_DONE)).toBe("half\n");
  });
});
