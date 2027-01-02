import { describe, expect, it } from "vitest";
import { workOf } from "../agent/work.ts";
import { PLACE_NOT_LEFT_LOOK_AGAIN_MS } from "../places/sessions-to-end.ts";
import { nextWake, runUntilIdle, startReadyStreams } from "../service/run.ts";
import type { TestApplication } from "../testing/fakes.ts";
import { ON_BLOG } from "../testing/orders-to-hold-back.ts";
import { liftPauseOn, pauseOn } from "../testing/pauses-given.ts";
import { letWorkSettle, oneStep, plan, statusOf } from "../testing/requests.ts";
import { pendingOf } from "../testing/sessions-at-work.ts";
import { leaveGatesOfBlogOutside, ofBlog, withBlogBesideShop } from "../testing/stopped-queues.ts";
import {
  appWithPlaces,
  askUrgent,
  second,
  startWork,
  statusesOf,
  streamsStopped,
  urgent,
} from "../testing/urgent-places.ts";

async function leaveRunGoingOnOutside(app: TestApplication): Promise<void> {
  await plan(app, second, oneStep);
  await startReadyStreams(app);
  const pending = await pendingOf(app);
  app.world.left = pending.flatMap(workOf).filter(({ kind }) => kind === "run");
  expect(app.world.left).toHaveLength(1);
}

describe("a boros that starts while the session of the one before goes on", () => {
  it("counts it as under way, so the urgent stream starts only once it was ended", async () => {
    const bench = appWithPlaces(1);
    const { app, mostAtOnce } = bench;
    await leaveRunGoingOnOutside(app);
    const { promise: mayStop, resolve: letStop } = Promise.withResolvers<void>();
    const stop = app.world.stop.bind(app.world);
    app.world.stop = async (work) => {
      await mayStop;
      await stop(work);
    };
    app.runtime.resume = () => mayStop.then(() => undefined);
    await askUrgent(app);
    const work = startWork(bench);
    await letWorkSettle();
    expect(await statusOf(app, second)).toMatchObject({ status: "running", isToldToGivePlace: true });
    expect(await statusesOf(app, urgent)).toEqual(["ready"]);

    letStop();
    await work.working;
    expect(streamsStopped(app)).toEqual([second]);
    expect(await statusesOf(app, second, urgent)).toEqual(["merged", "merged"]);
    expect(mostAtOnce()).toBe(1);
  });

  it("counts once the session that it carries itself, and starts nothing while the disk is short", async () => {
    const { app } = appWithPlaces(1);
    await leaveRunGoingOnOutside(app);
    await askUrgent(app);
    expect(await startReadyStreams(app, undefined, new Set([second]))).toBe(0);
    expect(await startReadyStreams(app, { kind: "short", freeBytes: 0 })).toBe(0);
    expect(await statusesOf(app, urgent)).toEqual(["ready"]);
  });

  it("gives the place of gates that nobody waits for to no one, and looks again a minute later until they ended", async () => {
    const bench = appWithPlaces(1);
    const app = withBlogBesideShop(bench.app);
    await leaveGatesOfBlogOutside(app, bench.clock);
    await pauseOn(app, ON_BLOG);
    await askUrgent(app);
    await runUntilIdle(app);
    expect(await statusesOf(app, ofBlog, urgent)).toEqual(["verifying", "ready"]);
    expect(await nextWake(app)).toBe(bench.clock.now() + PLACE_NOT_LEFT_LOOK_AGAIN_MS);

    app.world.left = [];
    await runUntilIdle(app);
    expect(await statusesOf(app, ofBlog, urgent)).toEqual(["verifying", "merged"]);
    expect(await nextWake(app)).toBeUndefined();
    await liftPauseOn(app, ON_BLOG);
    await runUntilIdle(app);
    expect(await statusesOf(app, ofBlog)).toEqual(["merged"]);
  });
});
