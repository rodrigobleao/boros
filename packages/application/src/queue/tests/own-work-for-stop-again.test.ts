import { InstantSchema, MS_PER_MINUTE, PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { steer } from "../../service/steer.ts";
import { handClock } from "../../testing/clocks.ts";
import { answerPlanning, carryingAtMost, firstTwoSteps } from "../../testing/divided.ts";
import {
  directoryOf,
  TEST_POLICY,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "../../testing/fakes.ts";
import { fromOwner, historyOf, oneStep, plan, statusOf, tell } from "../../testing/requests.ts";
import {
  ABORTED,
  BLOG,
  BOROS,
  listStreamsOf,
  planInProject,
  readStopsOf,
  withBorosBesideOthers,
} from "../../testing/stopped-queues.ts";

const PACE_MS = 10 * MS_PER_MINUTE;
const POLICY = PolicySchema.parse({
  ...TEST_POLICY,
  maxConcurrentStreams: 1,
  revisit: { times: 0 },
  routes: { implement: { runtime: "fake" }, plan: { runtime: "planner" } },
});
const books = StreamIdSchema.parse("books");
const maps = StreamIdSchema.parse("maps");
const games = StreamIdSchema.parse("games");
const pens = StreamIdSchema.parse("pens");
const pins = StreamIdSchema.parse("pins");
const cups = StreamIdSchema.parse("cups");
const own = StreamIdSchema.parse("improve-tests-cannot-run");
const next = StreamIdSchema.parse(`${own}-2`);
const FAR_AWAY = InstantSchema.parse(1_000_000_000_000);

type Changeable<Value> = { -readonly [Key in keyof Value]: Value[Key] };

const isOfBoros = (id: StreamId) => id.startsWith("improve-");
const isRehearsal = (id: StreamId) => id.startsWith("rehearsal-");

function shopThatStopsAgain(policy = POLICY) {
  const clock = handClock();
  const app: Changeable<TestApplication> = withBorosBesideOthers(testApplication({ clock, policy }));
  app.world.onGate = (_gate, _seen, { workspace: { stream } }) =>
    isOfBoros(stream) || isRehearsal(stream) ? { kind: "passed" } : ABORTED;
  const stopShopBy = async (...streams: StreamId[]) => {
    for (const id of streams) await plan(app, id, oneStep);
    await runUntilIdle(app);
  };
  const letQueueGoOnWithout = async (...streams: StreamId[]) => {
    for (const id of streams) await tell(app, id, { type: "CancelStream" });
    clock.advance(PACE_MS);
    await runUntilIdle(app);
  };
  return { app, stopShopBy, letQueueGoOnWithout };
}

async function listOwnStreamsOfStops(app: TestApplication, project = TEST_PROJECT) {
  return (await readStopsOf(app, project)).map(({ ownStream }) => ownStream);
}

function holdPlannerOf(app: TestApplication): void {
  app.world.onPlan = () => ({ kind: "postponed", why: "Out of quota.", until: FAR_AWAY });
}

describe("a second stop of a queue by the cause of an earlier one", () => {
  it.each<{ is: string; status: string; prepare: (app: TestApplication) => void }>([
    { is: "still to be planned", status: "queued", prepare: holdPlannerOf },
    {
      is: "parked for its owner",
      status: "parked",
      prepare: ({ world }) => {
        world.onChange = () => ({ paths: ["package.json"], lines: 1 });
      },
    },
    {
      is: "parked since its own gates could not run",
      status: "parked",
      prepare: ({ world }) => {
        world.onGate = (_gate, _seen, { workspace }) =>
          isRehearsal(workspace.stream) ? { kind: "passed" } : ABORTED;
      },
    },
  ])("names the work asked for the first while that is $is, and asks for no other", async (work) => {
    const { app, stopShopBy, letQueueGoOnWithout } = shopThatStopsAgain();
    work.prepare(app);
    await stopShopBy(books, maps);
    await letQueueGoOnWithout(books, maps);
    expect((await statusOf(app, own)).status).toBe(work.status);
    const before = await historyOf(app, own);

    await stopShopBy(games, pens);
    expect(await listOwnStreamsOfStops(app)).toEqual([own, own]);
    expect(await listStreamsOf(app, BOROS)).toEqual([own]);
    expect(await historyOf(app, own)).toEqual(before);
  });

  it("asks for new work once the first reached the trunk", async () => {
    const { app, stopShopBy, letQueueGoOnWithout } = shopThatStopsAgain();
    await stopShopBy(books, maps);
    await letQueueGoOnWithout(books, maps);
    expect((await statusOf(app, own)).status).toBe("merged");
    holdPlannerOf(app);
    await stopShopBy(games, pens);
    expect(await listOwnStreamsOfStops(app)).toEqual([own, next]);
    expect(await listStreamsOf(app, BOROS)).toEqual([own, next]);
  });

  it("asks for new work once the first was cancelled, and a third stop names that one", async () => {
    const { app, stopShopBy, letQueueGoOnWithout } = shopThatStopsAgain();
    holdPlannerOf(app);
    await stopShopBy(books, maps);
    await steer(app, fromOwner("cancel-own", BOROS.id), own, { type: "CancelStream" });
    expect(await statusOf(app, own)).toMatchObject({ status: "parked", reason: "cancelled" });
    await letQueueGoOnWithout(books, maps);
    await stopShopBy(games, pens);
    await letQueueGoOnWithout(games, pens);
    await stopShopBy(pins, cups);
    expect(await listOwnStreamsOfStops(app)).toEqual([own, next, next]);
    expect(await listStreamsOf(app, BOROS)).toEqual([own, next]);
  });
});

describe("a second stop by the cause of an earlier one, when the work asked for the first was divided", () => {
  async function divideWorkAskedForFirstStop(prepare: (app: TestApplication) => void) {
    const shop = shopThatStopsAgain(carryingAtMost(1, POLICY));
    answerPlanning(shop.app, firstTwoSteps);
    prepare(shop.app);
    await shop.stopShopBy(books, maps);
    await shop.letQueueGoOnWithout(books, maps);
    expect((await statusOf(shop.app, own)).status).toBe("divided");
    const ofParts = [`${own}-1`, `${own}-2`].map((id) => statusOf(shop.app, StreamIdSchema.parse(id)));
    return { ...shop, parts: (await Promise.all(ofParts)).map(({ status }) => status) };
  }

  it("asks for new work once its last part reached the trunk", async () => {
    const { app, stopShopBy, parts } = await divideWorkAskedForFirstStop(() => {});
    expect(parts).toEqual(["merged", "merged"]);
    holdPlannerOf(app);
    await stopShopBy(games, pens);
    expect(await listOwnStreamsOfStops(app)).toEqual([own, `${own}-3`]);
  });

  it("names it while its last part is parked, and asks for no other", async () => {
    const { app, stopShopBy, parts } = await divideWorkAskedForFirstStop(({ world }) => {
      world.onChange = () => ({ paths: ["package.json"], lines: 1 });
    });
    expect(parts).toEqual(["parked", "parked"]);
    await stopShopBy(games, pens);
    expect(await listOwnStreamsOfStops(app)).toEqual([own, own]);
    expect(await listStreamsOf(app, BOROS)).toEqual([own, `${own}-1`, `${own}-2`]);
  });
});

describe("a stop from before any project said selfUpdate", () => {
  it("names no work, and the stops by its cause after it ask for one between them", async () => {
    const { app, stopShopBy, letQueueGoOnWithout } = shopThatStopsAgain();
    holdPlannerOf(app);
    const { projects } = app;
    app.projects = directoryOf(TEST_PROJECT);
    await stopShopBy(books, maps);
    app.projects = projects;
    await letQueueGoOnWithout(books, maps);
    await stopShopBy(games, pens);
    await letQueueGoOnWithout(games, pens);
    await stopShopBy(pins, cups);
    expect(await listOwnStreamsOfStops(app)).toEqual([undefined, own, own]);
    expect(await listStreamsOf(app, BOROS)).toEqual([own]);
  });
});

describe("a stop by another cause while the work asked for the first one is open", () => {
  it("asks for work of its own, also when it is the same command that ends otherwise", async () => {
    const { app, stopShopBy, letQueueGoOnWithout } = shopThatStopsAgain();
    holdPlannerOf(app);
    await stopShopBy(books, maps);
    await letQueueGoOnWithout(books, maps);
    app.world.onGate = () => ({ ...ABORTED, exitCode: 137 });
    await stopShopBy(games, pens);
    expect(await listOwnStreamsOfStops(app)).toEqual([own, next]);
    expect((await historyOf(app, next))[0]?.body).toMatchObject({
      evidence: ["ended by a signal, with exit code 137", "Aborted"],
    });
  });
});

describe("one cause that stops the queues of two projects", () => {
  it("is asked for once, and the stops of both name that work", async () => {
    const { app, stopShopBy } = shopThatStopsAgain();
    holdPlannerOf(app);
    await stopShopBy(books, maps);
    for (const id of [games, pens]) await planInProject(app, BLOG, id);
    await runUntilIdle(app);
    expect(await listOwnStreamsOfStops(app)).toEqual([own]);
    expect(await listOwnStreamsOfStops(app, BLOG)).toEqual([own]);
    expect(await listStreamsOf(app, BOROS)).toEqual([own]);
  });
});
