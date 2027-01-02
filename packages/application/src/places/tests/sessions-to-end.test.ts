import { InstantSchema, MS_PER_MINUTE, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { Closing, WaitGivenUp } from "../../agent/closing.ts";
import { type OpenStream, readOpenStreams } from "../../log/open-streams.ts";
import { runUntilIdle } from "../../service/run.ts";
import { askOneStepAfter } from "../../testing/divided.ts";
import { TEST_POLICY, type TestApplication } from "../../testing/fakes.ts";
import { SHOP_OF_ACME } from "../../testing/orders-to-hold-back.ts";
import { fromOwner, historyOf, letWorkSettle, oneStep, plan, tell } from "../../testing/requests.ts";
import { givePlace, typesOf, withStop } from "../../testing/sessions-at-work.ts";
import { parkByCause } from "../../testing/stopped-queues.ts";
import { appWithPlaces, first, holdFirstSessionsOf, second } from "../../testing/urgent-places.ts";
import { endSessionForItsPlace } from "../give-place.ts";
import { findSessionsToEnd, SessionsEndedForPlaces, tellSchedulerWhoIsUrgent } from "../sessions-to-end.ts";

const doesNotEnd = () => new Promise<never>(() => {});
const PLACE_OF_SECOND = [{ id: second, origin: SHOP_OF_ACME }];

async function benchWithSecondAtWork() {
  const { app, clock } = appWithPlaces(1);
  holdFirstSessionsOf(app.world, second);
  for (const id of [second, first]) await plan(app, id, oneStep);
  clock.advance(1);
  void runUntilIdle(app);
  await letWorkSettle();
  const open = () => app.store.transaction((tx) => readOpenStreams(tx));
  return { app, clock, open };
}

function readWhatSchedulerIsTold(app: TestApplication, open: OpenStream[], urgent: ReadonlySet<StreamId>) {
  return app.store.transaction((tx) =>
    tellSchedulerWhoIsUrgent(tx, open, { urgent, pending: [] }, app.policy, app.clock.now()),
  );
}

describe("what the scheduler is told of the open streams", () => {
  it("is what was read and nothing more when none is urgent", async () => {
    const { app, open } = await benchWithSecondAtWork();
    const read = await open();
    expect(await readWhatSchedulerIsTold(app, read, new Set())).toBe(read);
  });

  it("is who is urgent, and the instant of the event that asked for each session under way", async () => {
    const { app, clock, open } = await benchWithSecondAtWork();
    const asked = (await historyOf(app, second)).find(({ body }) => body.type === "RunStarted");
    clock.advance(1);
    const read = await open();
    const told = await app.store.transaction((tx) =>
      tellSchedulerWhoIsUrgent(
        tx,
        read,
        { urgent: new Set([first]), pending: [] },
        app.policy,
        app.clock.now(),
      ),
    );
    expect(told.map(({ id, isUrgent, sessionBeganAt }) => ({ id, isUrgent, sessionBeganAt }))).toEqual([
      { id: second, isUrgent: false, sessionBeganAt: asked?.meta.occurredAt },
      { id: first, isUrgent: true, sessionBeganAt: undefined },
    ]);
  });

  it("has no instant for a session whose log does not say what asked for it", async () => {
    const { app, open } = await benchWithSecondAtWork();
    const withoutLog = (await open()).map((stream) => ({ ...stream, history: [] }));
    const told = await readWhatSchedulerIsTold(app, withoutLog, new Set([first]));
    expect(told.map(({ sessionBeganAt }) => sessionBeganAt)).toEqual([undefined, undefined]);
  });

  it("has the instant of a review that was put off only from when its reviewer takes work again", async () => {
    const routes = { ...TEST_POLICY.routes, review: { runtime: "another" } };
    const { app, clock } = appWithPlaces(1, {}, { review: { fromTier: "T0" }, routes });
    const askedAt = clock.now();
    const until = InstantSchema.parse(askedAt + MS_PER_MINUTE);
    app.world.onReview = () => ({ kind: "postponed", why: "Out of quota.", until });
    await plan(app, second, oneStep);
    await runUntilIdle(app);
    const readBeginnings = async () => {
      const open = await app.store.transaction((tx) => readOpenStreams(tx));
      const told = await readWhatSchedulerIsTold(app, open, new Set([second]));
      return told.map(({ state, sessionBeganAt }) => [state.status, sessionBeganAt]);
    };
    clock.advance(MS_PER_MINUTE - 1);
    expect(await readBeginnings()).toEqual([["reviewing", undefined]]);
    clock.advance(1);
    expect(await readBeginnings()).toEqual([["reviewing", askedAt]]);
  });

  it("is whether boros takes up by itself a parked stream that an urgent one comes after", async () => {
    const { app } = appWithPlaces(1);
    await parkByCause(app, [first]);
    await askOneStepAfter(app, second, [first]);
    const open = await app.store.transaction((tx) => readOpenStreams(tx));
    const told = await readWhatSchedulerIsTold(app, open, new Set([second]));
    const named = told.find(({ id }) => id === second)?.after;
    expect(named).toMatchObject([{ id: first, willBeTakenUpAgain: true }]);
  });
});

describe("a stream that was told to give its place", () => {
  const sessionsToEnd = async (
    { app, open }: Awaited<ReturnType<typeof benchWithSecondAtWork>>,
    atWork = [second],
  ) => {
    const taking = { atWork: new Set(atWork), leftAtWork: new Set<never>(), takingNoPlace: new Set<never>() };
    return findSessionsToEnd(await open(), app.policy, app.clock.now(), taking).map(({ id }) => id);
  };

  it("is named again for as long as its session is under way, and not once it is not", async () => {
    const bench = await benchWithSecondAtWork();
    expect(await sessionsToEnd(bench)).toEqual([]);
    await givePlace(withStop(bench.app, doesNotEndNow), second);
    expect(await sessionsToEnd(bench)).toEqual([second]);
    expect(await sessionsToEnd(bench, [])).toEqual([]);
  });

  it("is not named once it was told to stop", async () => {
    const bench = await benchWithSecondAtWork();
    const app = withStop(bench.app, doesNotEndNow);
    await givePlace(app, second);
    await tell(app, second, { type: "CancelStream", why: "It is not needed." });
    expect(await sessionsToEnd(bench)).toEqual([]);
  });
});

async function doesNotEndNow(): Promise<void> {}

describe("the sessions that are ended beside the work", () => {
  it("are ordered to end once while an order is under way, and may be ordered again once it is over", async () => {
    const { app } = await benchWithSecondAtWork();
    const stopsAsked: (() => void)[] = [];
    const held = withStop(app, () => new Promise((resolve) => stopsAsked.push(resolve)));
    const endings = new SessionsEndedForPlaces(held);
    endings.startEndingSessions(PLACE_OF_SECOND);
    endings.startEndingSessions(PLACE_OF_SECOND);
    await letWorkSettle();
    expect(stopsAsked).toHaveLength(1);

    stopsAsked[0]?.();
    await letWorkSettle();
    stopsAsked[1]?.();
    await letWorkSettle();
    endings.startEndingSessions(PLACE_OF_SECOND);
    await letWorkSettle();
    expect(stopsAsked).toHaveLength(3);
  });

  it("are none once boros began to close, which is no trouble", async () => {
    const { app } = await benchWithSecondAtWork();
    const closing = new Closing();
    const closes = { ...app, closing };
    closing.beginClosing();
    await expect(endSessionForItsPlace(closes, fromOwner("give-place"), second)).rejects.toThrow(WaitGivenUp);
    const told: unknown[] = [];
    app.troubles.hearEachTelling((subject) => told.push(subject));
    new SessionsEndedForPlaces(closes).startEndingSessions(PLACE_OF_SECOND);
    await letWorkSettle();
    expect(await typesOf(app, second)).not.toContain("StreamGivingPlace");
    expect(app.world.stopped).toEqual([]);
    expect(told).toEqual([]);
  });

  it("are waited for by a boros that closes, once their order was given", async () => {
    const { app } = await benchWithSecondAtWork();
    const closing = new Closing();
    new SessionsEndedForPlaces({ ...withStop(app, doesNotEnd), closing }).startEndingSessions(
      PLACE_OF_SECOND,
    );
    await letWorkSettle();
    closing.beginClosing();
    let hasEnded = false;
    void closing.listFailuresOnceWorkEnded().then(() => {
      hasEnded = true;
    });
    await letWorkSettle();
    expect(hasEnded).toBe(false);
  });
});
