import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_PLANNING,
  CALLS_OF_A_RUN,
  CALLS_OF_A_STEP,
  CALLS_OF_LOOKING_FOR_A_GUIDE,
} from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { FakeWorld, type TestApplication, testApplication } from "../testing/fakes.ts";
import {
  callRequestsInvalid,
  DIAGNOSIS,
  PLANNING,
  REVIEW,
  RUN,
  requestsFor,
  SAID_BY_VENDOR,
} from "../testing/invalid-requests.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { historyOf, statusOf, stream } from "../testing/requests.ts";

const READER_RUN = 1;
const WORKSPACE_CLEARED = 1;
const STOP_ANNOUNCED = 1;
const CALLS_OF_A_REVIEW = WORKSPACE_CLEARED + CALLS_OF_LOOKING_FOR_A_GUIDE + READER_RUN;
const CALLS_OF_A_STEP_ON_THE_TRUNK = CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;

const MERGED = { status: "merged" };
const STOPPED = { status: "parked", reason: "vendor_refused_request", detail: SAID_BY_VENDOR };

const SESSIONS = [
  {
    session: RUN,
    callsBefore: 0,
    callsOfEach: CALLS_OF_A_RUN,
    callsWhenAnswered: CALLS_OF_A_STEP_ON_THE_TRUNK,
  },
  {
    session: PLANNING,
    callsBefore: 0,
    callsOfEach: CALLS_OF_A_PLANNING,
    callsWhenAnswered: CALLS_OF_A_PLANNING + CALLS_OF_A_STEP_ON_THE_TRUNK,
  },
  {
    session: REVIEW,
    callsBefore: CALLS_OF_A_STEP,
    callsOfEach: CALLS_OF_A_REVIEW,
    callsWhenAnswered: CALLS_OF_A_REVIEW + CALLS_FROM_THE_TRUNK_ON,
  },
  {
    session: DIAGNOSIS,
    callsBefore: CALLS_OF_A_RUN,
    callsOfEach: READER_RUN,
    callsWhenAnswered: READER_RUN + CALLS_OF_A_STEP_ON_THE_TRUNK,
  },
];
const PATHS = SESSIONS.flatMap(({ session, callsBefore, callsOfEach, callsWhenAnswered }) => {
  const { work, purpose, before, after } = session;
  const asked = [...before, purpose, purpose];
  const once = { times: 1, calls: callsBefore + callsOfEach + callsWhenAnswered, ends: MERGED };
  const twice = { times: 2, calls: callsBefore + 2 * callsOfEach + STOP_ANNOUNCED, ends: STOPPED };
  return [
    { work, session, ...once, purposes: [...asked, ...after] },
    { work, session, ...twice, purposes: asked },
  ];
});

const purposesOf = (world: FakeWorld) => requestsFor(world).map(({ purpose }) => purpose);

describe.each(PATHS)(
  "the process dying at any call, with a request of the work $work called invalid $times times",
  ({ work, session, times, calls, ends, purposes }) => {
    const startWorld = () => {
      const world = new FakeWorld();
      callRequestsInvalid(world, session.purpose, times);
      return world;
    };
    const workAll = async (app: TestApplication) => {
      await session.start(app);
      await runUntilIdle(app);
    };

    it("dies at every call that the work makes: none is left out", async () => {
      const world = startWorld();
      expect(await callsIn(testApplication({ world, policy: session.policy }), workAll)).toBe(calls);
      expect(purposesOf(world)).toEqual(purposes);
    });

    it.each(everyDeath(calls))(
      "at call $atCall, $moment it took effect: a new process ends as one that lived, and pays for no session twice",
      async (death) => {
        const world = startWorld();
        const parts = { store: new MemoryStore(), world, policy: session.policy };
        const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
        await Promise.race([workAll(dying.app), dying.died]);
        await dying.atRest();

        const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
        await runUntilIdle(survivor);

        expect(await statusOf(survivor, stream)).toMatchObject(ends);
        const events = (await historyOf(survivor, stream)).map(({ body }) => body);
        const calledInvalid = events.filter(({ type }) => type === "RequestCalledInvalid");
        expect(calledInvalid).toHaveLength(times);
        expect(calledInvalid).toMatchObject(calledInvalid.map(() => ({ work, why: SAID_BY_VENDOR })));
        expect(purposesOf(world)).toEqual(purposes);
        expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(ends === MERGED ? 1 : 0);
      },
    );
  },
);
