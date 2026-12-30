import { type GateOutcome, InstantSchema, MS_PER_MINUTE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { entriesInOrder } from "../../testing/entry-line.ts";
import { testApplication } from "../../testing/fakes.ts";
import { ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import { liftPauseOn, pauseOn, readWhatPauseKeeps } from "../../testing/pauses-given.ts";
import { oneStep, plan, stream, until } from "../../testing/requests.ts";
import {
  abortGatesOf,
  CAUSE_ABORTED,
  parkByCause,
  readStopsOf,
  stopQueueByCause,
} from "../../testing/stopped-queues.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";

const PACE_MS = 10 * MS_PER_MINUTE;
const second = StreamIdSchema.parse("stream-2");

async function shopWithStoppedQueue() {
  const clock = handClock();
  const troubles = new RecordedTroubles();
  const app = testApplication({ clock, troubles });
  await parkByCause(app, [stream]);
  await stopQueueByCause(app);
  await plan(app, second, oneStep);
  abortGatesOf(app, () => false);
  clock.advance(PACE_MS);
  const listTroubles = () =>
    troubles.told.filter(({ about, wrong }) => about.startsWith("the rehearsal") && wrong.length > 0);
  return { app, clock, listTroubles };
}

async function shopWithRehearsalUnderWay() {
  const shop = await shopWithStoppedQueue();
  const { app } = shop;
  const round = Promise.withResolvers<GateOutcome>();
  const { onGates } = app.world;
  const roundsBefore = app.world.rounds.length;
  app.world.onGates = () => round.promise;
  const working = runUntilIdle(app);
  await until(() => app.world.rounds.length > roundsBefore);
  app.world.onGates = onGates;
  return { ...shop, round, working, roundsBefore };
}

const { gate, firstLines: detail } = CAUSE_ABORTED;
const ENDINGS: { readonly ends: string; readonly outcome: GateOutcome }[] = [
  { ends: "passes", outcome: { kind: "passed" } },
  { ends: "does not pass", outcome: { kind: "could_not_run", gate, detail } },
];

describe("the rehearsal of a stopped queue, under a pause", () => {
  it("does not start and wakes nobody, and is due at once when the pause is lifted", async () => {
    const { app, clock } = await shopWithStoppedQueue();
    await pauseOn(app, ON_SHOP);
    const [kept, stops] = [await readWhatPauseKeeps(app), await readStopsOf(app)];
    await runUntilIdle(app);
    expect(await nextWake(app)).toBeUndefined();
    expect(app.rehearsalTurns.asks).toBe(0);
    expect([await readWhatPauseKeeps(app), await readStopsOf(app)]).toEqual([kept, stops]);

    await liftPauseOn(app, ON_SHOP);
    expect(await nextWake(app, InstantSchema.parse(clock.now() - 1))).toBe(clock.now());
    await runUntilIdle(app);
    expect(entriesInOrder(app).toSorted()).toEqual([stream, second]);
  });

  it.each(ENDINGS)(
    "that was under way as it was given, and $ends, leaves the stop and the streams as they were, and is made again",
    async ({ outcome }) => {
      const { app, listTroubles, round, working, roundsBefore } = await shopWithRehearsalUnderWay();
      await pauseOn(app, ON_SHOP);
      const [kept, stops] = [await readWhatPauseKeeps(app), await readStopsOf(app)];
      round.resolve(outcome);
      await working;
      expect([await readWhatPauseKeeps(app), await readStopsOf(app)]).toEqual([kept, stops]);
      expect(listTroubles()).toEqual([]);
      expect(app.world.rounds).toHaveLength(roundsBefore + 1);

      await liftPauseOn(app, ON_SHOP);
      await runUntilIdle(app);
      expect(entriesInOrder(app).toSorted()).toEqual([stream, second]);
    },
  );

  it("starts no round when the pause came while its workspace was made ready, and tells no trouble", async () => {
    const { app, listTroubles } = await shopWithStoppedQueue();
    const roundsBefore = app.world.rounds.length;
    const { prepare } = app.world;
    app.world.prepare = async (project, id) => {
      app.world.prepare = prepare;
      await pauseOn(app, ON_SHOP);
      return prepare(project, id);
    };
    await runUntilIdle(app);
    expect(app.world.rounds).toHaveLength(roundsBefore);
    expect(listTroubles()).toEqual([]);
    await liftPauseOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(entriesInOrder(app).toSorted()).toEqual([stream, second]);
  });

  it("tells no trouble and keeps no instant when its workspace could not be made ready as the pause came", async () => {
    const { app, listTroubles } = await shopWithStoppedQueue();
    const { prepare } = app.world;
    app.world.prepare = async () => {
      await pauseOn(app, ON_SHOP);
      throw new Error("The folder went away.");
    };
    const stops = await readStopsOf(app);
    await runUntilIdle(app);
    expect(await readStopsOf(app)).toEqual(stops);
    expect(listTroubles()).toEqual([]);
    app.world.prepare = prepare;
  });
});
