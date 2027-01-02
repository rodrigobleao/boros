import { InstantSchema, MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { DISK_LOOK_AGAIN_MS } from "../installation/disk.ts";
import { nextWake } from "../service/run.ts";
import { FakeDisk, ROOMY_BYTES } from "../testing/disk.ts";
import { askOneStepAfter } from "../testing/divided.ts";
import { TEST_POLICY } from "../testing/fakes.ts";
import { drainOn, liftDrainOn, ON_BLOG, ON_SHOP } from "../testing/orders-to-hold-back.ts";
import { liftPauseOn, pauseOn } from "../testing/pauses-given.ts";
import { letWorkSettle, oneStep, plan, statusOf } from "../testing/requests.ts";
import {
  endStopOfQueue,
  ofBlog,
  planInBlog,
  stopQueue,
  withBlogBesideShop,
} from "../testing/stopped-queues.ts";
import { sayUrgency } from "../testing/urgency.ts";
import {
  appWithPlaces,
  askUrgent,
  first,
  holdFirstSessionsOf,
  laterUrgent,
  listSessions,
  second,
  startWork,
  statusesOf,
  streamsStopped,
  untilMerged,
  urgent,
  withPlaces,
} from "../testing/urgent-places.ts";

const disk = new FakeDisk();
type App = ReturnType<typeof appWithPlaces>["app"];

const HOLDS = [
  {
    by: "a short disk",
    hold: async () => {
      disk.free = 0;
    },
    release: async () => {
      disk.free = ROOMY_BYTES;
    },
  },
  {
    by: "a drain",
    hold: (app: App) => drainOn(app, ON_SHOP),
    release: (app: App) => liftDrainOn(app, ON_SHOP),
  },
  {
    by: "a pause",
    hold: (app: App) => pauseOn(app, ON_SHOP),
    release: (app: App) => liftPauseOn(app, ON_SHOP),
  },
  { by: "a stopped queue", hold: (app: App) => stopQueue(app), release: (app: App) => endStopOfQueue(app) },
];

describe("an urgent stream that could not use a place", () => {
  it.each(HOLDS)(
    "has no session ended for it while $by keeps it waiting, and has one once it is over",
    async ({ hold, release }) => {
      const bench = appWithPlaces(1, { disk });
      const app = withBlogBesideShop(bench.app);
      holdFirstSessionsOf(app.world, ofBlog);
      await planInBlog(app);
      const work = startWork({ ...bench, app });
      await letWorkSettle();
      await hold(app);
      await askUrgent(app);
      await work.lookAgain();
      await work.lookAgain();
      expect(app.world.stopped).toEqual([]);
      expect(await statusesOf(app, ofBlog, urgent)).toEqual(["running", "ready"]);

      await release(app);
      await work.letTimePass(DISK_LOOK_AGAIN_MS);
      await work.lookAgain();
      await work.working;
      expect(streamsStopped(app)).toEqual([ofBlog]);
      expect(await statusesOf(app, ofBlog, urgent)).toEqual(["merged", "merged"]);
    },
  );

  it("is looked at again a minute after the disk was short, though nothing else would wake the work", async () => {
    disk.free = ROOMY_BYTES;
    const bench = appWithPlaces(1, { disk });
    const { app } = bench;
    holdFirstSessionsOf(app.world, second);
    await plan(app, second, oneStep);
    const work = startWork(bench);
    await letWorkSettle();
    disk.free = 0;
    await askUrgent(app);
    await work.lookAgain();
    expect(work.timers.startedForMs).toEqual([DISK_LOOK_AGAIN_MS]);
    disk.free = ROOMY_BYTES;
    await work.letTimePass(DISK_LOOK_AGAIN_MS);
    await work.working;
    expect(await statusesOf(app, second, urgent)).toEqual(["merged", "merged"]);
  });

  it("has a session ended at the instant its reviewer takes work again, and none before", async () => {
    const routes = { ...TEST_POLICY.routes, review: { runtime: "another" } };
    const bench = appWithPlaces(1, {}, { review: { fromTier: "T0" }, routes });
    const { app, clock } = bench;
    const until = InstantSchema.parse(clock.now() + MS_PER_MINUTE);
    const endings = [{ kind: "postponed", why: "Out of quota.", until } as const];
    app.world.onReview = () => endings.shift() ?? { verdict: "approve", findings: [] };
    holdFirstSessionsOf(app.world, second);
    await askUrgent(app);
    await plan(app, second, oneStep);
    const work = startWork(bench);
    await letWorkSettle();
    await work.letTimePass(MS_PER_MINUTE - 1);
    await work.lookAgain();
    expect(await statusesOf(app, urgent, second)).toEqual(["reviewing", "running"]);
    expect(app.world.stopped).toEqual([]);

    await work.letTimePass(1);
    await work.working;
    expect(streamsStopped(app)).toEqual([second]);
    expect(listSessions(app).slice(0, 4)).toEqual([
      "urgent implement 1",
      "urgent review 1",
      "second implement 1",
      "urgent review 1",
    ]);
  });

  it("leaves the place to the work of the others while it comes after a stream that is not in the trunk", async () => {
    const bench = appWithPlaces(2);
    const { app } = bench;
    const sessions = holdFirstSessionsOf(app.world, first);
    await plan(app, first, oneStep);
    await plan(app, second, oneStep);
    await askOneStepAfter(app, urgent, [first]);
    await sayUrgency(app, urgent, true);
    const work = startWork(bench);
    await untilMerged(app, second);
    expect(await statusesOf(app, first, urgent)).toEqual(["running", "ready"]);
    sessions.endByItself(first);
    await work.working;
    expect(app.world.stopped).toEqual([]);
    expect((await statusOf(app, urgent)).status).toBe("merged");
  });

  it("has no session ended while its work waits for its next try, and has one when that try is due", async () => {
    const bench = appWithPlaces(2);
    const { app } = bench;
    holdFirstSessionsOf(app.world, first, laterUrgent);
    const failures = [new Error("The machine is busy.")];
    app.world.onGates = ({ ref }) => {
      const failure = ref.stream === urgent ? failures.shift() : undefined;
      if (failure !== undefined) throw failure;
      return { kind: "passed" };
    };
    for (const id of [first, laterUrgent]) await plan(app, id, oneStep);
    await askUrgent(app);
    const work = startWork(bench);
    await letWorkSettle();
    expect(await statusesOf(app, first, laterUrgent, urgent)).toEqual(["running", "ready", "verifying"]);

    await sayUrgency(app, laterUrgent, true);
    await work.lookAgain();
    expect(await statusesOf(app, first, laterUrgent, urgent)).toEqual(["running", "running", "verifying"]);
    expect(app.world.stopped).toEqual([]);

    const [pause] = work.timers.startedForMs.slice(-1);
    await work.letTimePass(pause ?? 0);
    await untilMerged(app, urgent);
    expect(streamsStopped(app)).toEqual([first]);
  });
});

describe("the next wake for an urgent stream that waits for a hold which only a paused stream knows", () => {
  it("is the end of that hold, though no place is free then, since a session can be ended", async () => {
    const bench = appWithPlaces(2);
    const app = withBlogBesideShop(bench.app);
    holdFirstSessionsOf(app.world, first);
    await plan(app, first, oneStep);
    const work = startWork({ ...bench, app });
    await letWorkSettle();
    const until = InstantSchema.parse(bench.clock.now() + MS_PER_MINUTE);
    app.world.onRun = () => ({ kind: "postponed", why: "Out of quota.", until });
    await planInBlog(app);
    await work.lookAgain();
    await pauseOn(app, ON_BLOG);
    const withOnePlace = { ...app, policy: withPlaces(1) };
    const wake = () => nextWake(withOnePlace, undefined, undefined, new Set([first]));
    await plan(app, urgent, oneStep);
    expect(await wake()).toBeUndefined();
    await sayUrgency(app, urgent, true);
    expect(await wake()).toBe(until);
    await pauseOn(app, ON_SHOP);
    expect(await wake()).toBeUndefined();
  });
});
