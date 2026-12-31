import { MS_PER_DAY, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { RunRequestSchema } from "../../agent/run-contract.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { NO_REPLAN_POLICY, TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import {
  COUNTED,
  DAY,
  EVIDENCE,
  id,
  improving,
  measured,
  NOTHING,
  opened,
  PARKED,
  proposal,
  REFUSED,
  START_MS,
} from "../../testing/proposing.ts";
import { historyOf, oneStep, plan, statusOf, tell } from "../../testing/requests.ts";
import { PROPOSALS_JSON_SCHEMA } from "../proposal.ts";
import { propose } from "../propose.ts";

describe("a project that lets boros ask work of it", () => {
  it("gets a request from what was measured: a stream that the system opened, which says what it rests on", async () => {
    const { app, project, asked } = await measured({}, [
      proposal("Fix The  Tests!", ["refused work 2 times"], "  Make the tests pass.\n"),
    ]);
    expect(await propose(app, project)).toEqual(opened("improve-fix-the-tests"));

    const history = await historyOf(app, id("improve-fix-the-tests"));
    expect(history.map((event) => event.body)).toEqual([
      { type: "StreamOpened", intent: "Make the tests pass.", evidence: [REFUSED] },
    ]);
    expect(history[0]?.meta).toMatchObject({
      organization: project.organization,
      project: project.id,
      actor: { kind: "system" },
      occurredAt: START_MS,
    });
    expect(asked()).toHaveLength(1);
  });

  it("asks a proposer that reads the repository of the project and writes nowhere, with the facts and its limits", async () => {
    const { app, project, asked } = await measured({ perDay: 3, open: 2 });
    await propose(app, project);

    expect(asked()).toEqual([
      {
        run: { stream: "shop", id: `propose-${DAY}-0-1` },
        purpose: "propose",
        workspace: { stream: "shop", path: "/repositories/shop.git" },
        step: 0,
        attempt: 1,
        route: { runtime: "fake" },
        instructions: EVIDENCE,
        brief: {
          opening: [
            "You are looking at how the work on this project went, to say what should be improved in the project next. You may read and run anything here, and change nothing.",
            "This folder is the repository of the project, with no file checked out. Read the code as the branch main has it, through git: `git ls-tree -r --name-only main` lists the files, `git show main:<path>` prints one, and `git grep -n <text> main` searches them all.",
            EVIDENCE,
            "Propose the smallest change.",
            "Answer with the requests that are worth making now, 2 at most. None is a good answer.",
          ].join("\n\n"),
        },
        limits: { costUsd: 10, timeoutMs: 30 * 60_000 },
        isolation: { ...app.isolation, protectedPaths: ["/repositories/shop.git"] },
        knownPlaces: { places: {}, recordOfPlaces: {} },
        environment: {},
        access: "read",
        answer: PROPOSALS_JSON_SCHEMA,
      },
    ]);
    expect(RunRequestSchema.parse(asked()[0])).toEqual(asked()[0]);
  });

  it("asks the route that the policy names for proposals, with the variables of the project", async () => {
    const proposer = { runtime: "fake", model: "proposer" };
    const policy = PolicySchema.parse({
      ...NO_REPLAN_POLICY,
      routes: { ...TEST_POLICY.routes, propose: proposer },
    });
    const { app, asked } = await measured({}, [], policy);
    const project = ProjectConfigSchema.parse({ ...improving(), environment: { STORE_DIR: "/caches/shop" } });
    await propose(app, project);

    expect(asked()).toMatchObject([{ route: proposer, environment: { STORE_DIR: "/caches/shop" } }]);
  });

  it("has what it asked for carried out like any request, and read before the trunk though it is ordinary code", async () => {
    const { app, project } = await measured({}, [proposal("fix-tests", [PARKED])]);
    await propose(app, project);
    await runUntilIdle(app);

    expect(await statusOf(app, id("improve-fix-tests"))).toMatchObject({ status: "merged" });
    expect(app.world.log.slice(-6)).toEqual([
      "plan improve-fix-tests",
      "run improve-fix-tests step 0 attempt 1",
      "gates improve-fix-tests",
      "commit improve-fix-tests step 0",
      "review improve-fix-tests round 1",
      "merge improve-fix-tests",
    ]);
  });
});

describe("a project that does not let boros ask work of it", () => {
  it("is never proposed to, whatever was measured: no proposer is asked", async () => {
    const { app, asked } = await measured({}, [proposal("fix-tests", [PARKED])]);

    expect(await propose(app, TEST_PROJECT)).toEqual(NOTHING);
    expect(asked()).toEqual([]);
    expect(await historyOf(app, id("improve-fix-tests"))).toEqual([]);
  });
});

describe("work in which nothing went wrong", () => {
  it("is nothing to propose from: no proposer is asked, of a log with no work and of one that went well", async () => {
    const project = improving();
    const app = testApplication({ project });
    expect(await propose(app, project)).toEqual(NOTHING);

    await plan(app, id("good"), oneStep);
    await runUntilIdle(app);
    expect(await propose(app, project)).toEqual(NOTHING);
    expect(app.world.requests.filter((request) => request.purpose === "propose")).toEqual([]);
  });
});

describe("how much boros asks of a project by itself", () => {
  const three = [proposal("one", [PARKED]), proposal("two", [REFUSED]), proposal("three", [COUNTED])];

  it("is never more requests in a day than the project allows: the first ones are opened, the rest dropped", async () => {
    const { app, project } = await measured({ perDay: 2, open: 4 }, three);
    expect(await propose(app, project)).toEqual(opened("improve-one", "improve-two"));
    expect(await historyOf(app, id("improve-three"))).toEqual([]);
  });

  it("is never more streams of its own with work ahead than the project allows", async () => {
    const { app, project } = await measured({ perDay: 6, open: 2 }, three);
    expect(await propose(app, project)).toEqual(opened("improve-one", "improve-two"));
  });

  it("is nothing while the requests of the last 24 hours are as many as a day allows, and something right after", async () => {
    const { app, project, clock, asked } = await measured({ perDay: 1, open: 4 }, three);
    expect(await propose(app, project)).toEqual(opened("improve-one"));
    expect(await propose(app, project)).toEqual(NOTHING);
    clock.advance(MS_PER_DAY - 1);
    expect(await propose(app, project)).toEqual(NOTHING);
    expect(asked()).toHaveLength(1);

    clock.advance(1);
    expect(await propose(app, project)).toEqual({
      opened: [id("improve-two")],
      problems: [
        "The proposal improve-one was dropped: boros already asked for work that rests on the same facts.",
      ],
    });
  });

  it("is nothing while as many of its streams as may be open have work ahead, whether they wait or work", async () => {
    const { app, project, asked } = await measured({ perDay: 6, open: 1 }, three);
    expect(await propose(app, project)).toEqual(opened("improve-one"));
    expect(await propose(app, project)).toEqual(NOTHING);
    expect(asked()).toHaveLength(1);
  });

  it.each([
    ["is in the trunk", async (app: Parameters<typeof runUntilIdle>[0]) => runUntilIdle(app)],
    [
      "is parked, whatever for",
      async (app: Parameters<typeof tell>[0]) => tell(app, id("improve-one"), { type: "CancelStream" }),
    ],
  ])("has room again once a stream of its own %s", async (_how, ended) => {
    const { app, project } = await measured({ perDay: 6, open: 1 }, three);
    await propose(app, project);
    await ended(app);
    expect((await propose(app, project)).opened).toEqual([id("improve-two")]);
  });
});
