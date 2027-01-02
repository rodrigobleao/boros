import type { StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { PLACE_NOT_LEFT_LOOK_AGAIN_MS } from "../places/sessions-to-end.ts";
import type { WorkStore } from "../ports.ts";
import { letWorkSettle, oneStep, plan, statusOf, tell, until } from "../testing/requests.ts";
import { typesOf } from "../testing/sessions-at-work.ts";
import { sayUrgency } from "../testing/urgency.ts";
import {
  appWithPlaces,
  askUrgent,
  type BenchOfPlaces,
  first,
  holdFirstSessionsOf,
  listSessions,
  second,
  startWork,
  statusesOf,
  streamsStopped,
  urgent,
} from "../testing/urgent-places.ts";

const cancel = { type: "CancelStream", why: "It is not needed." } as const;

function holdStops({ app: { world } }: BenchOfPlaces) {
  const { promise: mayStop, resolve: letStop } = Promise.withResolvers<void>();
  const stop = world.stop.bind(world);
  world.stop = async (work) => {
    if (work.ref.stream !== urgent) await mayStop;
    await stop(work);
  };
  return letStop;
}

async function askUrgentBesideTwoHeldRuns(bench: BenchOfPlaces) {
  const sessions = holdFirstSessionsOf(bench.app.world, first, second);
  for (const id of [first, second]) await plan(bench.app, id, oneStep);
  const work = startWork(bench);
  await letWorkSettle();
  await askUrgent(bench.app);
  await work.lookAgain();
  expect(await statusOf(bench.app, second)).toMatchObject({ isToldToGivePlace: true });
  return { work, sessions };
}

describe("an urgent stream that no longer needs the place while a session is ended for it", () => {
  it.each([
    {
      how: "was cancelled and so parked",
      giveUp: (app: BenchOfPlaces["app"]) => tell(app, urgent, cancel),
      left: "parked",
    },
    {
      how: "is no longer urgent",
      giveUp: (app: BenchOfPlaces["app"]) => sayUrgency(app, urgent, false),
      left: "ready",
    },
  ])(
    "leaves it to the stream that gave it when it $how, and no other session is ended",
    async ({ giveUp, left }) => {
      const bench = appWithPlaces(2);
      const { app, mostAtOnce } = bench;
      const letStop = holdStops(bench);
      const { work, sessions } = await askUrgentBesideTwoHeldRuns(bench);
      await giveUp(app);
      await work.lookAgain();
      letStop();
      await until(() => listSessions(app).includes("second implement 1 goes on"));
      expect(listSessions(app)).toEqual([
        "first implement 1",
        "second implement 1",
        "second implement 1 goes on",
      ]);
      expect(await statusesOf(app, urgent, first)).toEqual([left, "running"]);
      sessions.endByItself(first);
      await work.working;
      expect(streamsStopped(app)).toEqual([second]);
      expect(await statusesOf(app, first, second)).toEqual(["merged", "merged"]);
      expect(mostAtOnce()).toBe(2);
    },
  );
});

describe("a session that ends by itself as it is chosen", () => {
  it("has its answer count, and the urgent stream takes the place before its gates", async () => {
    const bench = appWithPlaces(1);
    const { app, mostAtOnce } = bench;
    const sessions = holdFirstSessionsOf(app.world, second);
    const stop = app.world.stop.bind(app.world);
    app.world.stop = async (each) => {
      sessions.endByItself(second);
      await until(async () => (await typesOf(app, second)).includes("RunSucceeded"));
      await stop(each);
    };
    await plan(app, second, oneStep);
    const work = startWork(bench);
    await letWorkSettle();
    await askUrgent(app);
    await work.lookAgain();
    await work.working;
    expect(listSessions(app)).toEqual(["second implement 1", "urgent implement 1"]);
    expect(await typesOf(app, second)).not.toContain("PlaceGiven");
    expect(app.world.rounds[0]?.ref.stream).toBe(urgent);
    expect(await statusesOf(app, second, urgent)).toEqual(["merged", "merged"]);
    expect(mostAtOnce()).toBe(1);
  });
});

function storeThatRefusesFirstOrderTo(stream: StreamId, store: WorkStore): WorkStore {
  let refusals = 0;
  return {
    transaction: (work) =>
      store.transaction((tx) =>
        work({
          ...tx,
          append: async (events) => {
            const isOrder = events.some(
              ({ body, meta }) => body.type === "StreamGivingPlace" && meta.stream === stream,
            );
            if (isOrder && refusals++ === 0) throw new Error("The store is busy.");
            await tx.append(events);
          },
        }),
      ),
    close: () => store.close(),
  };
}

describe("an order to end a session that failed", () => {
  const THE_PLACE = "the place that the stream second gives";

  it.each([
    {
      because: "the session could not be ended",
      isTold: true,
      words: "To give a place to other work, the run",
      fail: (bench: BenchOfPlaces) => {
        const { world } = bench.app;
        const stop = world.stop.bind(world);
        const failures = [new Error("The process does not end."), new Error("The process does not end.")];
        world.stop = async (each) => {
          const failure = failures.shift();
          if (failure !== undefined) throw failure;
          await stop(each);
        };
        return bench;
      },
    },
    {
      because: "the order could not be recorded",
      isTold: false,
      words:
        "The stream second was to give its place to an urgent one, and the order could not be recorded. It is given again at a later look at the work. The store is busy.",
      fail: (bench: BenchOfPlaces) => ({
        ...bench,
        app: { ...bench.app, store: storeThatRefusesFirstOrderTo(second, bench.app.store) },
      }),
    },
  ])(
    "is told and given again at the next pass, a minute later at most and with no look between, when $because",
    async ({ isTold, words, fail }) => {
      const bench = fail(appWithPlaces(1));
      const { app } = bench;
      const told: string[] = [];
      app.troubles.hearEachTelling(({ about }, wrong) => {
        if (about === THE_PLACE) told.push(wrong.join(" "));
      });
      holdFirstSessionsOf(app.world, second);
      await plan(app, second, oneStep);
      const work = startWork(bench);
      await letWorkSettle();
      await askUrgent(app);
      await work.lookAgain();
      expect(told).toEqual([expect.stringContaining(words)]);
      expect(await statusesOf(app, second, urgent)).toEqual(["running", "ready"]);
      expect(await statusOf(app, second)).toMatchObject({ isToldToGivePlace: isTold });
      const looks = work.countLooks();
      await letWorkSettle();
      expect(work.countLooks()).toBe(looks);

      await work.letTimePass(PLACE_NOT_LEFT_LOOK_AGAIN_MS);
      await work.working;
      expect(told.at(-1)).toBe("");
      expect(listSessions(app)).toEqual([
        "second implement 1",
        "urgent implement 1",
        "second implement 1 goes on",
      ]);
      expect(await statusesOf(app, second, urgent)).toEqual(["merged", "merged"]);
    },
  );
});
