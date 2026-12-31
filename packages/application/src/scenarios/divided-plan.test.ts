import { type Plan, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import { eventTypesOf, named } from "../testing/after.ts";
import {
  ASSUMPTIONS,
  ana,
  answerPlanning,
  ask,
  bodiesOf,
  carryingAtMost,
  firstPart,
  INTENT,
  recordedIn,
  secondPart,
  shop,
  storeWithTransactions,
  streamsIn,
  thirdPart,
  threeSteps,
} from "../testing/divided.ts";
import { FakeWorld, TEST_PROJECT, type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { openOwn } from "../testing/own.ts";
import { FORECAST_OF_TEST_POLICY } from "../testing/projects.ts";
import { historyOf, oneStep, plan, statusOf } from "../testing/requests.ts";
import { BLOG, planInProject, withBlogBesideShop } from "../testing/stopped-queues.ts";
import { spoil } from "../testing/unreadable.ts";

const PARTS = [firstPart, secondPart, thirdPart];

const linesOfStream = (stream: string, steps: number): string[] => [
  ...Array.from({ length: steps }, (_, step) => [
    `run ${stream} step ${step} attempt 1`,
    `gates ${stream}`,
    `commit ${stream} step ${step}`,
  ]).flat(),
  `merge ${stream}`,
];

const WAYS_TO_A_PLAN = [
  {
    way: "that a planner wrote",
    askWith: async (app: TestApplication, steps: Plan, more: object = {}) => {
      answerPlanning(app, steps);
      return ask(app, shop, more);
    },
    before: ["plan shop"],
    typesBeforePlan: ["StreamOpened", "PlanningStarted"],
    alsoSaid: { assumptions: ASSUMPTIONS, plannedOn: new FakeWorld().trunk },
  },
  {
    way: "that a request brought",
    askWith: (app: TestApplication, steps: Plan, more: object = {}) => ask(app, shop, { steps, ...more }),
    before: [],
    typesBeforePlan: [],
    alsoSaid: {},
  },
];

describe.each(WAYS_TO_A_PLAN)("a plan $way", ({ askWith, before, typesBeforePlan, alsoSaid }) => {
  it.each([
    { what: "at the limit of the policy", limit: 3 },
    { what: "under the limit of the policy", limit: 4 },
    { what: "of a policy with no limit", limit: undefined },
  ])("is carried by one stream when it is $what", async ({ limit }) => {
    const app = testApplication({ policy: carryingAtMost(limit) });
    expect((await askWith(app, threeSteps)).kind).toBe("accepted");
    await runUntilIdle(app);

    expect(await streamsIn(app)).toEqual([shop]);
    expect((await statusOf(app, shop)).status).toBe("merged");
    expect(app.world.log).toEqual([...before, ...linesOfStream("shop", 3)]);
  });

  it("is carried by its parts when it is over the limit, one after the other to the trunk, and by no run, gate or notice of its own", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    expect((await askWith(app, threeSteps)).kind).toBe("accepted");
    await runUntilIdle(app);

    expect(await streamsIn(app)).toEqual([shop, ...PARTS]);
    expect(await statusOf(app, shop)).toStrictEqual({ status: "divided", parts: PARTS });
    expect(await eventTypesOf(app, shop)).toEqual([...typesBeforePlan, "StreamPlanned", "StreamDivided"]);
    for (const part of PARTS) expect((await statusOf(app, part)).status).toBe("merged");
    expect(app.world.log).toEqual([...before, ...PARTS.flatMap((part) => linesOfStream(part, 1))]);
    expect(app.world.notices.map(({ stream, ending }) => [stream, ending])).toEqual(
      PARTS.map((part) => [part, "merged"]),
    );
  });

  it("opens each part with its own step, the words of the request, its place and the part before it", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    await askWith(app, threeSteps);
    await runUntilIdle(app);

    const openings = await Promise.all(PARTS.map(async (part) => (await bodiesOf(app, part))[0]));
    const opening = { type: "StreamPlanned", intent: INTENT, ...alsoSaid, forecast: FORECAST_OF_TEST_POLICY };
    const [model, endpoint, page] = threeSteps;
    expect(openings).toStrictEqual([
      { ...opening, plan: [model], part: { original: shop, number: 1, count: 3 } },
      {
        ...opening,
        plan: [endpoint],
        after: [firstPart],
        part: { original: shop, number: 2, count: 3 },
      },
      { ...opening, plan: [page], after: [secondPart], part: { original: shop, number: 3, count: 3 } },
    ]);
  });

  it("opens the parts in the name of whoever asked, each by a command of its own", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    await askWith(app, threeSteps);
    await runUntilIdle(app);

    const openings = await Promise.all([shop, ...PARTS].map(async (id) => (await historyOf(app, id))[0]));
    for (const opening of openings) {
      expect(opening?.meta).toMatchObject({
        organization: TEST_PROJECT.organization,
        project: TEST_PROJECT.id,
        actor: ana.actor,
      });
    }
    expect(new Set(openings.map((opening) => opening?.meta.causedBy)).size).toBe(4);
  });

  it("gives each part the autonomy that the request named", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    await askWith(app, threeSteps, { autonomy: "T3" });
    await runUntilIdle(app);
    for (const part of PARTS) expect((await bodiesOf(app, part))[0]).toMatchObject({ autonomy: "T3" });
  });

  it("gives its parts other names when a stream of whatever project has one of them", async () => {
    const app = withBlogBesideShop(testApplication({ policy: carryingAtMost(1) }));
    await planInProject(app, BLOG, secondPart);
    const ofBlog = await historyOf(app, secondPart);
    await askWith(app, threeSteps);
    await runUntilIdle(app);

    const parts = ["shop-2-1", "shop-2-2", "shop-2-3"];
    expect(await statusOf(app, shop)).toStrictEqual({ status: "divided", parts });
    expect(await streamsIn(app)).toEqual([secondPart, shop, ...parts]);
    expect((await historyOf(app, secondPart))[0]).toStrictEqual(ofBlog[0]);
  });
});

describe("the names of the parts of a divided plan", () => {
  it("are all of the first set that no stream has any of, however many sets are taken in part", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    for (const taken of ["shop-3", "shop-2-1", "shop-3-2"])
      await plan(app, StreamIdSchema.parse(taken), oneStep);
    await ask(app, shop, { steps: threeSteps });
    const parts = ["shop-4-1", "shop-4-2", "shop-4-3"];
    expect(await statusOf(app, shop)).toStrictEqual({ status: "divided", parts });
  });

  it("leave out the name of a stream whose log cannot be read, which keeps it", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    await plan(app, firstPart, oneStep);
    await spoil(app.store, firstPart);
    await ask(app, shop, { steps: threeSteps });
    const parts = ["shop-2-1", "shop-2-2", "shop-2-3"];
    expect(await statusOf(app, shop)).toStrictEqual({ status: "divided", parts });
  });
});

async function sealsOf(app: TestApplication) {
  const seals: { stream: string; title: string; lines: readonly string[] | undefined }[] = [];
  const { seal } = app.world;
  app.world.seal = (project, stream, label) => {
    seals.push({ stream, title: label.title, lines: label.issueReferencesAskedByIntent });
    return seal.call(app.world, project, stream, label);
  };
  await runUntilIdle(app);
  return seals;
}

describe("the parts of a divided plan", () => {
  it("each end their commit with the issues that the request refers to", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    await ask(app, shop, { steps: threeSteps });
    expect(await sealsOf(app)).toEqual(
      PARTS.map((stream, index) => ({ stream, title: threeSteps[index]?.title, lines: ["Refs #7"] })),
    );
  });

  it("are held to the policy as it is when a person asked, and a reviewer reads none that the policy lets by", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    answerPlanning(app);
    await ask(app, shop);
    await runUntilIdle(app);
    expect(app.world.requests.filter(({ purpose }) => purpose === "review")).toEqual([]);
  });

  it("are work of boros when boros asked: each rests on the same facts and is read before the trunk", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    answerPlanning(app);
    const facts = ["gate: tests » refused work 2 times in 1 stream."];
    await openOwn(app, shop, facts, INTENT);
    await runUntilIdle(app);

    for (const part of PARTS) {
      const [opening] = await historyOf(app, part);
      expect(opening?.meta.actor).toEqual({ kind: "system" });
      expect(opening?.body).toMatchObject({ type: "StreamPlanned", evidence: facts });
      expect(opening?.body).not.toHaveProperty("autonomy");
    }
    const reviewed = app.world.requests.filter(({ purpose }) => purpose === "review");
    expect(reviewed.map(({ run }) => run.stream)).toEqual(PARTS);
  });

  it("come after what the request came after when it brought its steps, and the first starts only then", async () => {
    const store = new MemoryStore();
    const app = testApplication({ store, policy: carryingAtMost(1) });
    await plan(app, named, oneStep);
    await ask(app, shop, { steps: threeSteps, after: [named] });
    await runUntilIdle(app);

    expect((await bodiesOf(app, firstPart))[0]).toMatchObject({ after: [named] });
    expect((await bodiesOf(app, secondPart))[0]).toMatchObject({ after: [firstPart] });
    const recorded = recordedIn(store);
    expect(recorded.indexOf(`${named} StreamMerged`)).toBeGreaterThan(0);
    expect(recorded.indexOf(`${firstPart} RunStarted`)).toBeGreaterThan(
      recorded.indexOf(`${named} StreamMerged`),
    );
    expect((await statusOf(app, thirdPart)).status).toBe("merged");
  });

  it("come after nothing that the request waited for before boros planned it", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    answerPlanning(app);
    await plan(app, named, oneStep);
    await ask(app, shop, { after: [named] });
    await runUntilIdle(app);
    expect((await bodiesOf(app, firstPart))[0]).not.toHaveProperty("after");
    expect((await statusOf(app, thirdPart)).status).toBe("merged");
  });

  it("are forecast from the merged streams of the project, which are read once for all of them", async () => {
    const store = new MemoryStore();
    const readings: string[] = [];
    const app = testApplication({
      policy: carryingAtMost(1),
      store: storeWithTransactions(store, (tx) => ({
        ...tx,
        streamsOf: (origin) => {
          readings.push("streamsOf");
          return tx.streamsOf(origin);
        },
      })),
    });
    await ask(app, shop, { steps: threeSteps });
    expect(readings).toEqual(["streamsOf"]);
    expect(await streamsIn({ store })).toEqual([shop, ...PARTS]);
  });
});
