import { PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { handleCommand } from "../../log/handle-command.ts";
import { type ProjectConfig, ProjectConfigSchema } from "../../project/project.ts";
import { streamsOf } from "../../service/front.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import {
  ChecksAnsweredByHand,
  first,
  further,
  REFUSED_FOR_CERTAIN,
  second,
  third,
  workUntilForgeAskedAboutEach,
} from "../../testing/entry-line.ts";
import { directoryOf, TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { fromOwner, oneStep, plan, statusOf, tell, until } from "../../testing/requests.ts";
import { positionsInEntryLine } from "../entry-line.ts";

const shop = PROJECT_CHECKED_ONCE_WHOLE;
const site = ProjectConfigSchema.parse({ ...PROJECT_CHECKED_ONCE_WHOLE, id: "site" });
const threePlaces = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 3 });
const ofSite = StreamIdSchema.parse("stream-of-the-site");

async function positionsIn(app: TestApplication, project: ProjectConfig = shop) {
  return Object.fromEntries(await positionsInEntryLine(app, await streamsOf(app, project)));
}

async function workUntilThirdIsCheckedFirst() {
  const checks = new ChecksAnsweredByHand();
  const app = testApplication({ project: shop, checks, policy: threePlaces });
  const ready = [third, first, second];
  const work = await workUntilForgeAskedAboutEach(app, checks, [first, second, third], ready);
  app.world.memory.repository.land("notes.txt", "from elsewhere\n");
  for (const question of ready.keys()) checks.answerQuestion(question);
  await checks.untilAsked(4);
  return { app, checks, ...work };
}

const statusIs = (app: TestApplication, id: StreamId, status: string) =>
  until(async () => (await statusOf(app, id)).status === status);

describe("the positions of the streams of a project in the line to the trunk", () => {
  it("count from the one that is checked on top of the trunk, in the order they became ready, and move up when it enters", async () => {
    const { app, checks, working } = await workUntilThirdIsCheckedFirst();
    expect(await statusOf(app, third)).toMatchObject({ status: "reverifying", awaits: "checks" });
    expect(await positionsIn(app)).toEqual({
      "stream-3": { position: 1, streamsInLine: 3 },
      "stream-1": { position: 2, streamsInLine: 3 },
      "stream-2": { position: 3, streamsInLine: 3 },
    });

    checks.answerQuestion(3);
    await checks.untilAsked(5);
    expect((await statusOf(app, third)).status).toBe("merged");
    expect(await positionsIn(app)).toEqual({
      "stream-1": { position: 1, streamsInLine: 2 },
      "stream-2": { position: 2, streamsInLine: 2 },
    });

    checks.passAllFromNowOn();
    await working;
    expect(await positionsIn(app)).toEqual({});
  });

  it("move up when the first is refused there, which has none while a run repairs it and the last one once it is ready again", async () => {
    const { app, checks, endRunOf, working } = await workUntilThirdIsCheckedFirst();
    checks.answerQuestion(3, REFUSED_FOR_CERTAIN);
    await checks.untilAsked(5);
    await statusIs(app, third, "running");
    expect(await positionsIn(app)).toEqual({
      "stream-1": { position: 1, streamsInLine: 2 },
      "stream-2": { position: 2, streamsInLine: 2 },
    });

    await endRunOf(third);
    await checks.untilAsked(6);
    checks.answerQuestion(5);
    await statusIs(app, third, "integrating");
    expect(await positionsIn(app)).toEqual({
      "stream-1": { position: 1, streamsInLine: 3 },
      "stream-2": { position: 2, streamsInLine: 3 },
      "stream-3": { position: 3, streamsInLine: 3 },
    });

    checks.passAllFromNowOn();
    await working;
  });

  it("are counted apart from those of another project, also when the streams of both are given at once", async () => {
    const checks = new ChecksAnsweredByHand();
    const app = { ...testApplication({ project: shop, checks }), projects: directoryOf(shop, site) };
    await app.store.transaction((tx) =>
      handleCommand(app, tx, fromOwner("plan-the-site", site.id), ofSite, {
        type: "PlanStream",
        intent: "Show the shop",
        plan: oneStep,
      }),
    );
    const { endRunOf, working } = await workUntilForgeAskedAboutEach(app, checks, [first, second]);
    await endRunOf(ofSite);
    await checks.untilAsked(3);
    app.world.memory.repository.land("notes.txt", "from elsewhere\n");
    for (const question of [0, 1, 2]) checks.answerQuestion(question);
    await checks.untilAsked(5);

    const positionsInShop = {
      "stream-1": { position: 1, streamsInLine: 2 },
      "stream-2": { position: 2, streamsInLine: 2 },
    };
    const positionsInSite = { "stream-of-the-site": { position: 1, streamsInLine: 1 } };
    expect(await positionsIn(app)).toEqual(positionsInShop);
    expect(await positionsIn(app, site)).toEqual(positionsInSite);
    const both = [...(await streamsOf(app, site)), ...(await streamsOf(app, shop))];
    expect(Object.fromEntries(await positionsInEntryLine(app, both))).toEqual({
      ...positionsInShop,
      ...positionsInSite,
    });

    checks.passAllFromNowOn();
    await working;
  });

  it("are none for a stream that runs, waits for the checks of its whole change, is parked or is in the trunk", async () => {
    const checks = new ChecksAnsweredByHand();
    const app = testApplication({ project: shop, checks });
    const work = await workUntilForgeAskedAboutEach(app, checks, [first, second]);
    checks.answerQuestion(0);
    await statusIs(app, first, "merged");
    await plan(app, third, oneStep);
    await tell(app, third, { type: "CancelStream" });
    await plan(app, further, oneStep);
    await work.lookAgain();
    const statuses = (await streamsOf(app, shop)).map(({ state }) => state.status);
    expect(statuses).toEqual(["merged", "checking", "parked", "running"]);
    expect(await positionsIn(app)).toEqual({});

    checks.passAllFromNowOn();
    await work.endRunOf(further);
    await work.working;
  });
});
