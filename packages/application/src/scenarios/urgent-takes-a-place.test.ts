import { describe, expect, it } from "vitest";
import { entriesInOrder } from "../testing/entry-line.ts";
import { historyOf, letWorkSettle, oneStep, plan, statusOf, until } from "../testing/requests.ts";
import { placeGivenIn, typesOf } from "../testing/sessions-at-work.ts";
import { ofBlog, planInBlog, withBlogBesideShop } from "../testing/stopped-queues.ts";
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
  third,
  untilMerged,
  urgent,
} from "../testing/urgent-places.ts";

describe("an urgent stream asked while a run has the only place", () => {
  it("runs at once in that place, and the stream that gave it goes on in the same session before one that never started", async () => {
    const bench = appWithPlaces(1);
    const { app, mostAtOnce } = bench;
    holdFirstSessionsOf(app.world, second);
    await plan(app, second, oneStep);
    const work = startWork(bench);
    await letWorkSettle();
    await plan(app, first, oneStep);
    await askUrgent(app);
    await work.lookAgain();
    await work.working;

    expect(listSessions(app)).toEqual([
      "second implement 1",
      "urgent implement 1",
      "second implement 1 goes on",
      "first implement 1",
    ]);
    const [cut, , goesOn] = app.world.requests;
    expect(goesOn?.session).toBe(`session-of-${cut?.run.id}`);
    expect(entriesInOrder(app)).toEqual([urgent, second, first]);
    expect(await placeGivenIn(app, second)).toMatchObject({ attempt: 1, agentBegan: true });
    expect((await typesOf(app, second)).filter((type) => /Failed|Parked/.test(type))).toEqual([]);
    expect(mostAtOnce()).toBe(1);
  });

  it("starts only once the session has ended, while the work of the others goes on", async () => {
    const bench = appWithPlaces(2);
    const { app, mostAtOnce } = bench;
    const sessions = holdFirstSessionsOf(app.world, first, second);
    const { promise: mayStop, resolve: letStop } = Promise.withResolvers<void>();
    const stop = app.world.stop.bind(app.world);
    app.world.stop = async (work) => {
      await mayStop;
      await stop(work);
    };
    for (const id of [first, second]) await plan(app, id, oneStep);
    const work = startWork(bench);
    await letWorkSettle();
    await askUrgent(app);
    await work.lookAgain();
    expect(await statusOf(app, second)).toMatchObject({ status: "running", isToldToGivePlace: true });
    expect((await statusOf(app, urgent)).status).toBe("ready");

    sessions.endByItself(first);
    await untilMerged(app, first, urgent);
    expect((await statusOf(app, second)).status).toBe("running");

    letStop();
    await work.working;
    expect((await statusOf(app, second)).status).toBe("merged");
    expect(mostAtOnce()).toBe(2);
  });

  it("takes the place of a stream of another project, since the places are of the whole installation", async () => {
    const bench = appWithPlaces(1);
    const app = withBlogBesideShop(bench.app);
    holdFirstSessionsOf(app.world, ofBlog);
    await planInBlog(app);
    const work = startWork({ ...bench, app });
    await letWorkSettle();
    await askUrgent(app);
    await work.lookAgain();
    await work.working;
    expect(streamsStopped(app)).toEqual([ofBlog]);
    expect(await statusesOf(app, ofBlog, urgent)).toEqual(["merged", "merged"]);
    const ordered = (await historyOf(app, ofBlog)).find(({ body }) => body.type === "StreamGivingPlace");
    expect(ordered?.meta).toMatchObject({ project: "blog", actor: { kind: "system" } });
  });

  it("takes the place of the session that began last, by the event that asked for it and not by the age of the stream", async () => {
    const bench = appWithPlaces(2, {}, { review: { fromTier: "T0" } });
    const { app, clock, mostAtOnce } = bench;
    const review = Promise.withResolvers<never>();
    const sessions = holdFirstSessionsOf(app.world, first, second);
    const { onSession } = app.world;
    app.world.onSession = (request) =>
      request.workspace.stream === first && request.purpose === "review" && request.session === undefined
        ? review.promise
        : onSession(request);
    for (const id of [first, second]) await plan(app, id, oneStep);
    const work = startWork(bench);
    await letWorkSettle();
    clock.advance(1);
    sessions.endByItself(first);
    await letWorkSettle();
    expect(await statusesOf(app, first, second)).toEqual(["reviewing", "running"]);

    clock.advance(1);
    await askUrgent(app);
    await work.lookAgain();
    expect(streamsStopped(app)).toEqual([first]);
    await until(() => listSessions(app).includes("first review 1 goes on"));
    expect(listSessions(app).slice(-3)).toEqual([
      "urgent implement 1",
      "urgent review 1",
      "first review 1 goes on",
    ]);
    sessions.endByItself(second);
    await work.working;
    expect(await statusesOf(app, first, second, urgent)).toEqual(["merged", "merged", "merged"]);
    expect(mostAtOnce()).toBe(2);
  });
});

describe("urgent streams when the places do not serve them all", () => {
  it("go by age among themselves, and one session ends for each", async () => {
    const bench = appWithPlaces(1);
    const { app, mostAtOnce } = bench;
    holdFirstSessionsOf(app.world, first);
    await plan(app, first, oneStep);
    const work = startWork(bench);
    await letWorkSettle();
    await plan(app, urgent, oneStep);
    await askUrgent(app, laterUrgent);
    await askUrgent(app, urgent);
    await work.lookAgain();
    await work.working;
    expect(listSessions(app)).toEqual([
      "first implement 1",
      "urgent implement 1",
      "later-urgent implement 1",
      "first implement 1 goes on",
    ]);
    expect(entriesInOrder(app)).toEqual([urgent, laterUrgent, first]);
    expect(mostAtOnce()).toBe(1);
  });

  it("end no session when every one at work is of an urgent stream, and take the first place to be left", async () => {
    const bench = appWithPlaces(2);
    const { app, mostAtOnce } = bench;
    const sessions = holdFirstSessionsOf(app.world, first, second);
    for (const id of [first, second]) await askUrgent(app, id);
    const work = startWork(bench);
    await letWorkSettle();
    await plan(app, third, oneStep);
    await askUrgent(app);
    await work.lookAgain();
    expect(await statusesOf(app, first, second, urgent)).toEqual(["running", "running", "ready"]);

    sessions.endByItself(second);
    await untilMerged(app, second, urgent);
    expect((await statusOf(app, first)).status).toBe("running");
    sessions.endByItself(first);
    await work.working;
    expect(app.world.stopped).toEqual([]);
    expect(listSessions(app).slice(-2)).toEqual(["urgent implement 1", "third implement 1"]);
    expect(mostAtOnce()).toBe(2);
  });

  it("end nothing when only gates are at work, and take the first place to be left", async () => {
    const bench = appWithPlaces(1);
    const { app, mostAtOnce } = bench;
    const gates = Promise.withResolvers<{ kind: "passed" }>();
    app.world.onGates = ({ ref }) => (ref.stream === first ? gates.promise : { kind: "passed" });
    await plan(app, first, oneStep);
    const work = startWork(bench);
    await letWorkSettle();
    await askUrgent(app);
    await work.lookAgain();
    expect(await statusesOf(app, first, urgent)).toEqual(["verifying", "ready"]);

    gates.resolve({ kind: "passed" });
    await work.working;
    expect(app.world.stopped).toEqual([]);
    expect(await statusesOf(app, first, urgent)).toEqual(["merged", "merged"]);
    expect(mostAtOnce()).toBe(1);
  });
});
