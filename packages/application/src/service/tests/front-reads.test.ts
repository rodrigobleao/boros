import { ActorIdSchema, MS_PER_DAY, NO_USAGE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Application } from "../../ports.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { listStandingQueueStops } from "../../queue/tell-stopped-queues.ts";
import { handClock } from "../../testing/clocks.ts";
import { directoryOf, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { oneStep } from "../../testing/requests.ts";
import { endStopOfQueue, readStopsOf, stopQueue } from "../../testing/stopped-queues.ts";
import { lookAt } from "../../testing/stored.ts";
import {
  type Asker,
  askForWork,
  reportOn,
  streamOf,
  streamsOf,
  summaryOver,
  WorkRequestSchema,
  workUntilTold,
} from "../front.ts";

const BLOG = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });
const ELSEWHERE = ProjectConfigSchema.parse({ ...TEST_PROJECT, organization: "other" });

const person = (name: string, project = TEST_PROJECT): Asker => ({
  project,
  actor: { kind: "person", id: ActorIdSchema.parse(name) },
});
const ana = person("ana");

const books = StreamIdSchema.parse("books");
const maps = StreamIdSchema.parse("maps");
const intent = "Sell books in the shop.";
const wanted = WorkRequestSchema.parse({ intent });
const named = WorkRequestSchema.parse({ intent, stream: books });
const planned = WorkRequestSchema.parse({ intent, stream: books, steps: oneStep });

/** An application on a clock that stands still until a test moves it. */
function standing() {
  const clock = handClock(5_000);
  return { app: testApplication({ clock }), clock };
}

/** Works until nothing is left to do now, as `boros run` does. */
const work = (app: Application) => workUntilTold(app, { before: () => {}, wait: () => false });

const statusOf = async (app: Application, stream = books, project = TEST_PROJECT) =>
  (await streamOf(app, project, stream))?.state.status;

describe("reading the streams of a project", () => {
  it("tells of one stream what its events tell: where it is, its sessions, what they consumed, and when", async () => {
    const store = new MemoryStore();
    const app = testApplication({ store });
    const { stream } = await askForWork(app, ana, wanted);
    await work(app);

    const events = store.eventsOf(stream);
    const reading = await streamOf(app, TEST_PROJECT, stream);
    expect(reading).toEqual({
      id: stream,
      history: events,
      state: { status: "merged", commit: app.world.trunk, trunk: { kind: "asked", reading: 1 } },
      sessions: 2,
      usage: expect.objectContaining({ costMicroUsd: 2 * app.world.usage.costMicroUsd }),
      createdAt: events[0]?.meta.occurredAt,
      updatedAt: events.at(-1)?.meta.occurredAt,
    });
    expect(reading?.updatedAt).toBeGreaterThan(reading?.createdAt ?? 0);
  });

  it("tells of a stream that has one event that it began and last moved at that event", async () => {
    const store = new MemoryStore();
    const app = testApplication({ store });
    await askForWork(app, ana, named);

    const [only, ...others] = store.eventsOf(books);
    expect(others).toEqual([]);
    expect(await streamOf(app, TEST_PROJECT, books)).toMatchObject({
      id: books,
      history: [only],
      createdAt: only?.meta.occurredAt,
      updatedAt: only?.meta.occurredAt,
    });
  });

  it("does not find a stream that has no events, nor one of another project or organization", async () => {
    const { app } = standing();
    await askForWork(app, person("ana", BLOG), named);
    await askForWork(app, person("ana", ELSEWHERE), { ...named, stream: maps });

    expect(await streamOf(app, TEST_PROJECT, StreamIdSchema.parse("nothing"))).toBeUndefined();
    expect(await streamOf(app, TEST_PROJECT, books)).toBeUndefined();
    expect(await streamOf(app, TEST_PROJECT, maps)).toBeUndefined();
    expect(await statusOf(app, books, BLOG)).toBe("queued");
    expect(await statusOf(app, maps, ELSEWHERE)).toBe("queued");
  });

  it("lists the streams of the project in the order they were created, and none of another", async () => {
    const { app } = standing();
    await askForWork(app, ana, planned);
    await askForWork(app, person("ana", BLOG), { ...named, stream: StreamIdSchema.parse("posts") });
    await askForWork(app, ana, { ...named, stream: maps });

    const listed = await streamsOf(app, TEST_PROJECT);
    expect(listed.map((reading) => [reading.id, reading.state.status])).toEqual([
      [books, "ready"],
      [maps, "queued"],
    ]);
    expect(listed).toEqual([
      await streamOf(app, TEST_PROJECT, books),
      await streamOf(app, TEST_PROJECT, maps),
    ]);
    expect((await streamsOf(app, BLOG)).map((reading) => reading.id)).toEqual(["posts"]);
  });
});

describe("the report and the summary of a project", () => {
  it("report all its work, or the streams that began in the last days, counted back from now", async () => {
    const { app, clock } = standing();
    await askForWork(app, ana, named);
    clock.advance(MS_PER_DAY);
    await askForWork(app, ana, { ...named, stream: maps });
    await askForWork(app, person("ana", BLOG), named);

    expect((await reportOn(app, TEST_PROJECT)).streams).toBe(2);
    expect((await reportOn(app, TEST_PROJECT, 1)).streams).toBe(2);
    clock.advance(1);
    expect((await reportOn(app, TEST_PROJECT, 1)).streams).toBe(1);
    expect((await reportOn(app, TEST_PROJECT, 2)).streams).toBe(2);
    expect((await reportOn(app, TEST_PROJECT)).streams).toBe(2);
  });

  it("summarize what happened in the last days up to now, and never look before the first instant", async () => {
    const { app, clock } = standing();
    await askForWork(app, ana, planned);
    await askForWork(app, person("ana", BLOG), { ...planned, stream: maps });
    await work(app);

    const today = await summaryOver(app, TEST_PROJECT, 1);
    expect(today.window).toEqual({ since: 0, until: 5_000 });
    expect(today.merged.map((each) => each.stream)).toEqual([books]);

    clock.advance(2 * MS_PER_DAY);
    const later = await summaryOver(app, TEST_PROJECT, 1);
    expect(later.window).toEqual({ since: 5_000 + MS_PER_DAY, until: 5_000 + 2 * MS_PER_DAY });
    expect(later.merged).toEqual([]);
  });

  it("count the looks of the project that the store keeps, in the same days, and none of another project", async () => {
    const { app, clock } = standing();
    const usage = { ...NO_USAGE, inputTokens: 500, costMicroUsd: 30_000 };
    const elsewhere = { ...lookAt("propose-blog", 5_000, usage), project: BLOG.id };
    await app.store.transaction(async (tx) => {
      await tx.recordLook(lookAt("propose-old", 5_000, usage, ["improve-tests"]));
      await tx.recordLook(elsewhere);
    });
    clock.advance(2 * MS_PER_DAY);
    await app.store.transaction((tx) => tx.recordLook(lookAt("propose-new", clock.now(), usage)));

    const all = await reportOn(app, TEST_PROJECT);
    expect(all.looks).toMatchObject({ runs: 2, askedForWork: 1, usage: { costMicroUsd: 60_000 } });
    expect(all.usage.costMicroUsd).toBe(60_000);
    expect((await reportOn(app, TEST_PROJECT, 1)).looks).toMatchObject({ runs: 1, askedForWork: 0 });
    const today = await summaryOver(app, TEST_PROJECT, 1);
    expect(today.looks).toMatchObject({ runs: 1, askedForWork: 0, usage: { costMicroUsd: 30_000 } });
    expect(today.consumed).toEqual({ usage: today.looks.usage, sessions: 1 });
  });
});

describe("the stops of the queues that stand", () => {
  it("are those of every project of this boros, in the order of the projects, with none that ended and none of a project it does not have", async () => {
    const { app } = standing();
    const both = { ...app, projects: directoryOf(TEST_PROJECT, BLOG) };
    expect(await listStandingQueueStops(both)).toEqual([]);

    await stopQueue(app, BLOG);
    await stopQueue(app, ELSEWHERE);
    expect(await listStandingQueueStops(both)).toEqual(await readStopsOf(app, BLOG));
    await stopQueue(app, TEST_PROJECT, { gate: "rules" });
    expect((await listStandingQueueStops(both)).map(({ project, gate }) => [project, gate])).toEqual([
      ["shop", "rules"],
      ["blog", "install"],
    ]);

    await endStopOfQueue(app, BLOG);
    expect((await listStandingQueueStops(both)).map(({ project }) => project)).toEqual(["shop"]);
  });
});
