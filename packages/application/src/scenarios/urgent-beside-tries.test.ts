import { InstantSchema, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { PLACE_NOT_LEFT_LOOK_AGAIN_MS } from "../places/sessions-to-end.ts";
import { nextWake, runUntilIdle } from "../service/run.ts";
import type { TestApplication } from "../testing/fakes.ts";
import { ON_BLOG } from "../testing/orders-to-hold-back.ts";
import { pauseOn } from "../testing/pauses-given.ts";
import { letWorkSettle, oneStep, plan } from "../testing/requests.ts";
import { pendingOf } from "../testing/sessions-at-work.ts";
import { planInBlog, withBlogBesideShop } from "../testing/stopped-queues.ts";
import { sayUrgency } from "../testing/urgency.ts";
import {
  appWithPlaces,
  askUrgent,
  first,
  holdFirstSessionsOf,
  startWork,
  statusesOf,
  urgent,
  withPlaces,
} from "../testing/urgent-places.ts";

const withOnePlace = (app: TestApplication) => ({ ...app, policy: withPlaces(1) });

function failGates(app: TestApplication): void {
  app.world.onGates = () => {
    throw new Error("The machine is busy.");
  };
}

async function lastNextTry(app: TestApplication): Promise<number> {
  return Math.max(...(await pendingOf(app)).map(({ retryAt }) => retryAt ?? 0));
}

async function benchWithGatesOfFirstWaiting() {
  const bench = appWithPlaces(2);
  const app = withBlogBesideShop(bench.app);
  failGates(app);
  await plan(app, first, oneStep);
  await runUntilIdle(app);
  const until = InstantSchema.parse(bench.clock.now() + 1);
  expect(await lastNextTry(app)).toBeGreaterThan(until);
  app.world.onRun = () => ({ kind: "postponed", why: "Out of quota.", until });
  return { app, clock: bench.clock, until };
}

describe("an urgent stream whose work failed and is due again", () => {
  it("has its gates run before those of an older stream, when one place serves both", async () => {
    const { app, clock } = appWithPlaces(2);
    failGates(app);
    for (const id of [first, urgent]) await plan(app, id, oneStep);
    await runUntilIdle(app);
    expect(await statusesOf(app, first, urgent)).toEqual(["verifying", "verifying"]);
    await sayUrgency(app, urgent, true);
    clock.advance((await lastNextTry(app)) - clock.now());
    const rounds: StreamId[] = [];
    app.world.onGates = ({ workspace }) => {
      rounds.push(workspace.stream);
      return { kind: "passed" };
    };
    await runUntilIdle(withOnePlace(app));
    expect(rounds[0]).toBe(urgent);
    expect(await statusesOf(app, first, urgent)).toEqual(["merged", "merged"]);
  });

  it("is looked at again a minute later while a session keeps the place, and at its next try before that", async () => {
    const bench = appWithPlaces(2);
    const { app, clock } = bench;
    holdFirstSessionsOf(app.world, first);
    failGates(app);
    await plan(app, first, oneStep);
    await askUrgent(app);
    startWork(bench);
    await letWorkSettle();
    expect(await statusesOf(app, first, urgent)).toEqual(["running", "verifying"]);
    const wake = () => nextWake(withOnePlace(app), undefined, undefined, new Set([first]));
    const nextTry = await lastNextTry(app);
    expect(await wake()).toBe(nextTry);
    clock.advance(nextTry - clock.now());
    expect(await wake()).toBe(nextTry + PLACE_NOT_LEFT_LOOK_AGAIN_MS);
  });
});

describe("the next wake for an urgent stream beside an older one that has no work under way", () => {
  it("is now when the hold that it waited out is over, since it goes before the older one", async () => {
    const { app, clock, until } = await benchWithGatesOfFirstWaiting();
    await askUrgent(app);
    await runUntilIdle(app);
    clock.advance(1);
    expect(await nextWake(withOnePlace(app))).toBe(until);
  });

  it("is the end of a hold that only a paused stream knows, since it goes before the older one", async () => {
    const { app, until } = await benchWithGatesOfFirstWaiting();
    await planInBlog(app);
    await runUntilIdle(app);
    await pauseOn(app, ON_BLOG);
    await askUrgent(app);
    expect(await nextWake(withOnePlace(app))).toBe(until);
  });
});
