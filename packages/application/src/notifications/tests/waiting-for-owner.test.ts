import {
  type CommitId,
  CommitIdSchema,
  NO_USAGE,
  type Policy,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { ProjectConfig } from "../../project/project.ts";
import { LookSchema } from "../../reports/look.ts";
import { runUntilIdle } from "../../service/run.ts";
import { TEST_POLICY, TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { projectWhoseIssuesAreRead } from "../../testing/readings-of-issues.ts";
import { historyOf, oneStep, plan, tell } from "../../testing/requests.ts";
import {
  BLOG,
  endStopOfQueue,
  ofBlog,
  planInBlog,
  stopQueue,
  withBlogBesideShop,
} from "../../testing/stopped-queues.ts";
import { historyOfBodies, lookAt, parked, planned } from "../../testing/stored.ts";
import { spoil } from "../../testing/unreadable.ts";
import { listWhatWaitsForOwner, listWhatWaitsInEveryProject } from "../waiting-for-owner.ts";

const id = (name: string): StreamId => StreamIdSchema.parse(name);
const commit = (digit: string): CommitId => CommitIdSchema.parse(digit.repeat(40));
const [books, maps] = [id("books"), id("maps")];

function waitingIn(
  { store }: Pick<TestApplication, "store">,
  streams: readonly StreamId[] = [],
  project: ProjectConfig = TEST_PROJECT,
  policy: Policy = TEST_POLICY,
) {
  return store.transaction((tx) => listWhatWaitsForOwner(tx, project, { streams, policy }));
}

type StreamHeld = readonly [name: string, ...bodies: (readonly [number, unknown])[]];

async function applicationOver(store: MemoryStore, ...streams: StreamHeld[]) {
  const app = testApplication({ store });
  const events = streams.flatMap(([name, ...bodies]) => historyOfBodies(name, bodies));
  await app.store.transaction((tx) => tx.append(events));
  return app;
}

const applicationHolding = (...streams: StreamHeld[]) => applicationOver(new MemoryStore(), ...streams);

describe("a stream parked for a reason that boros does not take up by itself", () => {
  it("waits, under the event that parked it last and since then", async () => {
    const app = await applicationHolding([
      "books",
      [10, planned()],
      [20, parked("No try passed.")],
      [30, { type: "StreamResumed" }],
      [40, parked("No try passed.")],
    ]);
    expect(await waitingIn(app, [books])).toEqual([
      { kind: "parked", key: "event-books-4", since: 40, stream: books, reason: "attempts_exhausted" },
    ]);
  });

  it("waits under its park also when more was recorded of it after that", async () => {
    const left = { type: "ProcessesEnded", work: "run", effect: "effect-1", count: 1 };
    const app = await applicationHolding([
      "books",
      [10, planned()],
      [20, parked("No try passed.")],
      [30, left],
    ]);
    expect(await waitingIn(app, [books])).toMatchObject([{ key: "event-books-2", since: 20 }]);
  });

  it("does not wait while it was taken up, nor once it was cancelled", async () => {
    const stopped = [
      [10, planned()],
      [20, parked("No try passed.")],
    ] as const;
    const app = await applicationHolding(
      ["books", ...stopped, [30, { type: "StreamResumed" }]],
      ["maps", ...stopped, [30, parked("Dropped.", "cancelled")]],
    );
    expect(await waitingIn(app, [books, maps])).toEqual([]);
  });

  it("is judged only when the caller hands it in, in the order that the caller gives", async () => {
    const stopped = [
      [10, planned()],
      [20, parked("No try passed.")],
    ] as const;
    const app = await applicationHolding(["books", ...stopped], ["maps", ...stopped]);
    const streamsTold = async (...streams: StreamId[]) =>
      (await waitingIn(app, streams)).map(({ key }) => key);
    expect(await streamsTold()).toEqual([]);
    expect(await streamsTold(maps)).toEqual(["event-maps-2"]);
    expect(await streamsTold(maps, books)).toEqual(["event-maps-2", "event-books-2"]);
  });
});

describe("a stream parked for a reason that boros takes up by itself", () => {
  const failing = (reason: string) =>
    applicationHolding(["books", [10, planned()], [20, parked("It failed.", reason)]]);
  const NO_REVISITS: Policy = { ...TEST_POLICY, revisit: { ...TEST_POLICY.revisit, times: 0 } };

  it("waits only once the policy has no revisit left", async () => {
    const app = await failing("effect_failed");
    expect(await waitingIn(app, [books])).toEqual([]);
    expect(await waitingIn(app, [books], TEST_PROJECT, NO_REVISITS)).toMatchObject([
      { kind: "parked", stream: books, reason: "effect_failed" },
    ]);
  });

  it("does not wait as could_not_run while the queue of its project is stopped, which waits in its place", async () => {
    const app = await failing("could_not_run");
    const kindsTold = async () =>
      (await waitingIn(app, [books], TEST_PROJECT, NO_REVISITS)).map(({ kind }) => kind);
    await stopQueue(app, BLOG);
    expect(await kindsTold()).toEqual(["parked"]);
    await stopQueue(app);
    expect(await kindsTold()).toEqual(["queue_stopped"]);
    await endStopOfQueue(app);
    expect(await kindsTold()).toEqual(["parked"]);
  });
});

describe("a change above what its request lets in", () => {
  it("waits for an authorization, by its stream and the commit that it keeps, and no longer once it is let in", async () => {
    const app = testApplication({
      policy: { ...TEST_POLICY, risk: { ...TEST_POLICY.risk, autonomy: "T0" } },
    });
    await plan(app, books, oneStep);
    await runUntilIdle(app);
    const history = await historyOf(app, books);
    const park = history.findLast(({ body }) => body.type === "StreamParked");
    const assessed = history.findLast(({ body }) => body.type === "ChangeAssessed")?.body;
    if (assessed?.type !== "ChangeAssessed") throw new Error("The change of the test was not assessed.");
    expect(park?.body).toMatchObject({ reason: "needs_authorization" });
    expect(await waitingIn(app, [books])).toEqual([
      {
        kind: "authorization",
        key: park?.meta.id,
        since: park?.meta.occurredAt,
        stream: books,
        commit: assessed.head,
      },
    ]);

    await tell(app, books, { type: "AuthorizeStream" });
    expect(await waitingIn(app, [books])).toEqual([]);
  });
});

describe("a stream parked as after_ended", () => {
  const MAPS_BEHIND_BOOKS = [
    "maps",
    [1, planned()],
    [2, { ...parked("The stream books ended.", "after_ended"), cameAfter: "books" }],
  ] as const;

  it("waits only once the stream that its park names was cancelled", async () => {
    const app = await applicationHolding(MAPS_BEHIND_BOOKS);
    await plan(app, books, oneStep);
    expect(await waitingIn(app, [maps])).toEqual([]);

    await tell(app, books, { type: "CancelStream" });
    expect(await waitingIn(app, [books, maps])).toEqual([
      { kind: "parked", key: "event-maps-2", since: 2, stream: maps, reason: "after_ended" },
    ]);
  });

  it("waits when the log of the stream that its park names cannot be read, and that other one does not", async () => {
    const store = new MemoryStore();
    const app = await applicationOver(store, MAPS_BEHIND_BOOKS);
    await plan(app, books, oneStep);
    await spoil(store, books);
    expect(await waitingIn(app, [books, maps])).toMatchObject([{ kind: "parked", stream: maps }]);
  });
});

describe("an issue", () => {
  const project = projectWhoseIssuesAreRead();
  const QUESTION = { kind: "needs_decision", question: "Which?", choices: ["A", "B"], wouldChoose: "A" };
  const page = "https://github.com/acme/shop/issues/7";
  const read = (recordedAt: number, digest: string, answer: object) =>
    LookSchema.parse({
      ...lookAt(`look-${recordedAt}`, recordedAt, NO_USAGE),
      issues: {
        kind: "read",
        round: `issues-${recordedAt}`,
        commit: commit("a"),
        issues: [{ number: 7, title: "Which shop?", page, changedAt: recordedAt, digest, answer }],
      },
    });

  it("waits while its newest answer needs a decision, by its number and page, under its digest, since it was read", async () => {
    const { store } = testApplication({ project });
    await store.transaction((tx) => tx.recordLook(read(100, "digest-1", QUESTION)));
    expect(await waitingIn({ store }, [], project)).toEqual([
      { kind: "decision", key: "digest-1", since: 100, issue: { number: 7, page } },
    ]);

    await store.transaction((tx) => tx.recordLook(read(200, "digest-2", { kind: "same_as", issue: 3 })));
    expect(await waitingIn({ store }, [], project)).toEqual([]);

    await store.transaction((tx) => tx.recordLook(read(300, "digest-3", QUESTION)));
    expect(await waitingIn({ store }, [], project)).toMatchObject([{ key: "digest-3", since: 300 }]);
  });

  it("does not wait in a project whose issues are read no longer", async () => {
    const { store } = testApplication({ project });
    await store.transaction((tx) => tx.recordLook(read(100, "digest-1", QUESTION)));
    expect(await waitingIn({ store }, [], projectWhoseIssuesAreRead(null))).toEqual([]);
    expect(await waitingIn({ store }, [], TEST_PROJECT)).toEqual([]);
  });
});

describe("a stop of the queue", () => {
  it("waits in its project alone, under its id and since it began, while it stands", async () => {
    const app = testApplication({});
    await stopQueue(app);
    expect(await waitingIn(app)).toEqual([{ kind: "queue_stopped", key: "stop-of-shop", since: 5 }]);
    expect(await waitingIn(app, [], BLOG)).toEqual([]);
    await endStopOfQueue(app);
    expect(await waitingIn(app)).toEqual([]);
  });
});

describe("what waits in every project", () => {
  it("leaves out a stream that the policy of this boros still takes up again", async () => {
    const app = await applicationHolding([
      "books",
      [10, planned()],
      [20, parked("It failed.", "effect_failed")],
    ]);
    expect(await listWhatWaitsInEveryProject(app)).toEqual([{ project: "shop", waiting: [] }]);
  });

  it("is told of each project apart, with every stream of it judged", async () => {
    const app = withBlogBesideShop(testApplication({}));
    await plan(app, books, oneStep);
    await planInBlog(app);
    await stopQueue(app, BLOG);
    const end = historyOfBodies("books", [
      [1, planned()],
      [2, parked("No try passed.")],
    ]).slice(1);
    await app.store.transaction((tx) => tx.append(end));
    expect(await historyOf(app, ofBlog)).toHaveLength(1);
    expect(await listWhatWaitsInEveryProject(app)).toEqual([
      {
        project: "shop",
        waiting: [
          { kind: "parked", key: "event-books-2", since: 2, stream: books, reason: "attempts_exhausted" },
        ],
      },
      { project: "blog", waiting: [{ kind: "queue_stopped", key: "stop-of-blog", since: 5 }] },
    ]);
  });
});
