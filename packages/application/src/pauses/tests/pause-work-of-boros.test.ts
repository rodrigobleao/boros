import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { RunRequest } from "../../agent/run-contract.ts";
import { handleCommand } from "../../log/handle-command.ts";
import type { Work } from "../../ports.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { workUntilTold } from "../../service/front.ts";
import { runUntilIdle } from "../../service/run.ts";
import { handNews } from "../../testing/beside-lasting-run.ts";
import { startBorosThatCloses, waitForEver } from "../../testing/closing-boros.ts";
import { DONE } from "../../testing/endings.ts";
import { kindsOfWorkInLogOf } from "../../testing/entry-line.ts";
import { TEST_POLICY, TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { ON_BLOG, ON_INSTALLATION, ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import { liftPauseOn, pauseAndEndWorkOn, pauseOn, readWhatPauseKeeps } from "../../testing/pauses-given.ts";
import { fromOwner, oneStep, plan, statusOf, stream, until } from "../../testing/requests.ts";
import {
  leaveRunAskedByDeadProcess,
  ofBlog,
  planInBlog,
  withBlogBesideShop,
} from "../../testing/stopped-queues.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { runLeftUnderWay } from "../../testing/work-under-pause.ts";

const project = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  setup: [{ name: "install", command: ["install"] }],
  gates: [
    { name: "lint", command: ["lint"] },
    { name: "tests", command: ["tests"] },
  ],
});
const routes = { ...TEST_POLICY.routes, review: { runtime: "other-family" } };
const policy = PolicySchema.parse({ ...TEST_POLICY, routes });
const KINDS_OF_ONE_THAT_ENTERED = [
  ...["StreamPlanned", "RunStarted", "RunSucceeded", "GatesPassed", "StepSealed"],
  ...["ChangeAssessed", "ReviewPassed", "StreamMerged"],
];

function shopUnderReview() {
  const troubles = new RecordedTroubles();
  const app = testApplication({ project, policy, troubles });
  app.world.onChange = () => ({ paths: ["package.json"], lines: 12 });
  const gatesRun: string[] = [];
  app.world.onGate = ({ name }) => {
    gatesRun.push(name);
    return { kind: "passed" };
  };
  const listWrong = () => [...troubles.told, ...troubles.ofRuntimes].filter(({ wrong }) => wrong.length > 0);
  return { app, gatesRun, troubles, listWrong };
}

type Shop = ReturnType<typeof shopUnderReview>;

const GATES_OF_ONE_THAT_ENTERED = ["install", "install", "lint", "tests"];

async function expectSameEndAsUnpaused(
  { app, gatesRun, listWrong }: Shop,
  gates = GATES_OF_ONE_THAT_ENTERED,
): Promise<void> {
  const kept = await readWhatPauseKeeps(app);
  expect(kept.failures).toEqual([0]);
  await runUntilIdle(app);
  expect(await readWhatPauseKeeps(app)).toEqual(kept);
  await liftPauseOn(app, ON_SHOP);
  await runUntilIdle(app);
  expect(await kindsOfWorkInLogOf(app, stream)).toEqual(KINDS_OF_ONE_THAT_ENTERED);
  expect(gatesRun).toEqual(gates);
  expect(listWrong()).toEqual([]);
}

const lastTheFirstTime = (app: TestApplication, isAsked: (request: RunRequest) => boolean) => {
  let hasLasted = false;
  app.world.onSession = (request) => {
    if (hasLasted || !isAsked(request)) return undefined;
    hasLasted = true;
    return waitForEver();
  };
};

describe("the session that is under way as a pause is given", () => {
  it.each([
    { session: "the run of a step", purpose: "implement", setupsAgain: 1 },
    { session: "a review", purpose: "review", setupsAgain: 0 },
  ])(
    "is ended when it is $session, costs nothing, and starts again under its name",
    async ({ purpose, setupsAgain }) => {
      const shop = shopUnderReview();
      const { app } = shop;
      lastTheFirstTime(app, (request) => request.purpose === purpose);
      await plan(app, stream, oneStep);
      const working = runUntilIdle(app);
      await until(() => app.world.requests.some((request) => request.purpose === purpose));

      expect((await pauseAndEndWorkOn(app, ON_SHOP)).ended).toBe(1);
      await working;
      expect(await app.world.list()).toEqual([]);

      await expectSameEndAsUnpaused(shop, [
        ...Array(setupsAgain).fill("install"),
        ...GATES_OF_ONE_THAT_ENTERED,
      ]);
      const asked = app.world.requests.filter((request) => request.purpose === purpose);
      expect(asked).toHaveLength(2);
      expect(asked[1]).toMatchObject({ run: asked[0]?.run, attempt: 1 });
    },
  );

  it("finds its workspace as it was left when it starts again, and cleans it for the next one as ever", async () => {
    const { app } = shopUnderReview();
    const found: (string | undefined)[] = [];
    app.world.onRun = ({ workspace: { path } }) => {
      found.push(app.world.memory.read(path, "half.txt"));
      app.world.memory.write(path, "half.txt", "half done");
      return found.length === 1 ? waitForEver() : DONE;
    };
    await plan(app, stream, oneStep);
    const working = runUntilIdle(app);
    await until(() => found.length === 1);
    await pauseAndEndWorkOn(app, ON_SHOP);
    await working;
    await liftPauseOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(found).toEqual([undefined, "half done"]);
    expect(app.world.opened.slice(0, 2)).toEqual([`prepare ${stream}`, `reopen ${stream}`]);
  });

  it("finds its workspace as it was left too when the pause ended the setup before it", async () => {
    const { app } = shopUnderReview();
    const { onGates } = app.world;
    app.world.onGates = ({ workspace: { path } }) => {
      app.world.memory.write(path, "half.txt", "half installed");
      return waitForEver();
    };
    await plan(app, stream, oneStep);
    const working = runUntilIdle(app);
    await until(() => app.world.rounds.length === 1);
    await pauseAndEndWorkOn(app, ON_SHOP);
    await working;
    app.world.onGates = onGates;
    await liftPauseOn(app, ON_SHOP);
    let found: string | undefined;
    app.world.onRun = ({ workspace: { path } }) => {
      found = app.world.memory.read(path, "half.txt");
      return DONE;
    };
    await runUntilIdle(app);
    expect(found).toBe("half installed");
    expect(app.world.rounds[1]?.ref).toEqual(app.world.rounds[0]?.ref);
  });
});

describe("what a pause keeps from starting in the middle of an effect", () => {
  it("is the session of a run whose setup ended as it was given", async () => {
    const shop = shopUnderReview();
    const { app } = shop;
    const { onGates } = app.world;
    app.world.onGates = async (...asked) => {
      const ended = await onGates(...asked);
      if (app.world.rounds.length === 1) await pauseOn(app, ON_SHOP);
      return ended;
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(app.world.requests).toEqual([]);
    await expectSameEndAsUnpaused(shop);
  });

  it.each([{ boros: "alone" }, { boros: "that may close too" }])(
    "is the second gate of a round, under a boros $boros, and the first is not run again",
    async ({ boros }) => {
      const shop = shopUnderReview();
      const { app, gatesRun } = shop;
      const { onGates } = app.world;
      app.world.onGates = (request, isGivenUp) =>
        onGates(request, async () => {
          if (gatesRun.at(-1) === "lint" && gatesRun.length === 3) await pauseOn(app, ON_SHOP);
          return (await isGivenUp?.()) ?? false;
        });
      await plan(app, stream, oneStep);
      if (boros === "alone") await runUntilIdle(app);
      else {
        const { seen, beginToClose } = startBorosThatCloses(app);
        await until(() => seen.includes("idle"));
        await beginToClose();
      }
      expect(gatesRun).toEqual(["install", "install", "lint"]);
      app.world.onGates = onGates;
      await expectSameEndAsUnpaused(shop);
    },
  );

  it("starts nothing for the last word of a stream that is told to stop, though nobody stopped its work yet", async () => {
    const { app, gatesRun } = shopUnderReview();
    await leaveRunAskedByDeadProcess(app);
    await pauseOn(app, ON_SHOP);
    const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
    await app.store.transaction((tx) => handleCommand(app, tx, fromOwner("cancel"), stream, cancel));
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect([app.world.requests, gatesRun]).toEqual([[], []]);
  });
});

describe("a boros that finds a pause whose work nobody ended", () => {
  it("ends it at its next pass when the work started as the pause was given, and the work of another project goes on", async () => {
    const app = withBlogBesideShop(testApplication({}));
    const started: string[] = [];
    const runOfBlog = Promise.withResolvers<typeof DONE>();
    app.world.onRun = ({ workspace }) => {
      started.push(workspace.stream);
      if (workspace.stream === ofBlog) return runOfBlog.promise;
      return started.filter((each) => each === stream).length === 1 ? waitForEver() : DONE;
    };
    await plan(app, stream, oneStep);
    await planInBlog(app);
    const news = handNews();
    const working = runUntilIdle(app, news.asked);
    await until(() => started.length === 2);
    await pauseOn(app, ON_SHOP);
    news.raise();
    await until(async () => (await app.world.list()).length === 1);
    expect((await app.world.list())[0]?.ref.stream).toBe(ofBlog);
    runOfBlog.resolve(DONE);
    await working;
    expect((await statusOf(app, ofBlog)).status).toBe("merged");
    expect((await statusOf(app, stream)).status).toBe("running");

    await liftPauseOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it.each([
    { scope: ON_SHOP, isEnded: true },
    { scope: ON_INSTALLATION, isEnded: true },
    { scope: ON_BLOG, isEnded: false },
  ])(
    "ends it before it opens its door when it starts, and only in its scope: %o",
    async ({ scope, isEnded }) => {
      const app = withBlogBesideShop(testApplication({}));
      const work = await runLeftUnderWay(app);
      await pauseOn(app, scope);
      let atTheDoor: Work[] | undefined;
      const before = async () => {
        atTheDoor = await app.world.list();
      };
      await workUntilTold(app, { before, wait: () => false });
      expect(atTheDoor).toEqual(isEnded ? [] : [work]);
      expect(app.world.stopped).toEqual([]);
    },
  );

  it("tells as a trouble what it cannot end, goes on, and tells that it is over once a pass ends it", async () => {
    const troubles = new RecordedTroubles();
    const app = testApplication({ troubles });
    const work = await runLeftUnderWay(app);
    await pauseOn(app, ON_SHOP);
    const { endForNow } = app.world;
    app.world.endForNow = () => Promise.reject(new Error("They do not end."));
    await runUntilIdle(app);
    const why = `The run ${work.ref.id} of the stream stream-1 may still go on: They do not end.`;
    expect(troubles.lastToldOf("the work that a pause ends")).toEqual([why]);
    expect(troubles.kindOfEachSubject.get("the work that a pause ends")).toBe("ended");

    app.world.endForNow = endForNow;
    await runUntilIdle(app);
    expect(troubles.lastToldOf("the work that a pause ends")).toEqual([]);
  });

  it("asks what is under way only while a project is paused", async () => {
    const app = testApplication({});
    const list = () => Promise.reject(new Error("No list."));
    const underWay = Object.assign(Object.create(app.world), { list });
    await plan(app, stream, oneStep);
    await runUntilIdle({ ...app, underWay });
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});
