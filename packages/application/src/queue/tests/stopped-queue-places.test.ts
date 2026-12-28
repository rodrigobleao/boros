import { OrganizationIdSchema, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { handleCommand } from "../../log/handle-command.ts";
import { runUntilIdle } from "../../service/run.ts";
import { handNews } from "../../testing/beside-lasting-run.ts";
import { DONE } from "../../testing/endings.ts";
import { kindsInLogOf } from "../../testing/entry-line.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import {
  fromOwner,
  letWorkSettle,
  oneStep,
  open,
  plan,
  statusOf,
  stream,
  until,
} from "../../testing/requests.ts";
import {
  BLOG,
  endStopOfQueue,
  leaveRunAskedByDeadProcess,
  ofBlog,
  planInBlog,
  RUN_OF_BLOG,
  readWhatIsKeptOf,
  stopQueue,
  withBlogBesideShop,
} from "../../testing/stopped-queues.ts";

const other = StreamIdSchema.parse("stream-2");
const third = StreamIdSchema.parse("stream-3");
const ONE_PLACE = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });

describe("the places of the policy, while the queue of a project is stopped", () => {
  it("are left by its streams to another project and to the plans of its own, though there is only one", async () => {
    const app = withBlogBesideShop(testApplication({ policy: ONE_PLACE }));
    await leaveRunAskedByDeadProcess(app);
    await stopQueue(app);
    await plan(app, other, oneStep);
    await open(app, third);
    await planInBlog(app);
    const held = [stream, other];
    const kept = await readWhatIsKeptOf(app, held);
    await runUntilIdle(app);

    expect((await statusOf(app, ofBlog)).status).toBe("merged");
    expect(await kindsInLogOf(app, third)).toEqual(["StreamOpened", "PlanningStarted", "StreamPlanned"]);
    expect(await readWhatIsKeptOf(app, held)).toEqual(kept);

    await endStopOfQueue(app);
    await runUntilIdle(app);
    for (const id of [stream, other, third]) expect((await statusOf(app, id)).status).toBe("merged");
  });

  it("are still held by its run under way, which ends and is reported, and are free once only its gates are left", async () => {
    const app = withBlogBesideShop(testApplication({ policy: ONE_PLACE }));
    const runOfShop = Promise.withResolvers<typeof DONE>();
    const runOfBlog = Promise.withResolvers<typeof DONE>();
    app.world.onRun = ({ workspace }) => (workspace.stream === stream ? runOfShop : runOfBlog).promise;
    await plan(app, stream, oneStep);
    const { asked, raise } = handNews();
    const working = runUntilIdle(app, asked);
    await until(() => app.world.log.includes("run stream-1 step 0 attempt 1"));

    await stopQueue(app);
    await planInBlog(app);
    raise();
    await letWorkSettle();
    expect((await statusOf(app, ofBlog)).status).toBe("ready");
    expect((await statusOf(app, stream)).status).toBe("running");

    runOfShop.resolve(DONE);
    await until(() => app.world.log.includes(RUN_OF_BLOG));
    expect(await statusOf(app, stream)).toMatchObject({ status: "verifying", awaits: "gates" });
    runOfBlog.resolve(DONE);
    await working;
    expect((await statusOf(app, ofBlog)).status).toBe("merged");
    expect(app.world.rounds.map(({ workspace }) => workspace.stream)).toEqual([ofBlog]);
  });

  it("change nothing for another project, whose stream does what it does with no stop", async () => {
    const deliverBlog = async (isShopStopped: boolean) => {
      const app = withBlogBesideShop(testApplication({}));
      if (isShopStopped) await stopQueue(app);
      await planInBlog(app);
      await runUntilIdle(app);
      return { kinds: await kindsInLogOf(app, ofBlog), log: app.world.log, notices: app.world.notices };
    };
    expect(await deliverBlog(true)).toEqual(await deliverBlog(false));
  });

  it("tell apart the projects of two organizations that have the same name", async () => {
    const app = testApplication({});
    const ofRival = StreamIdSchema.parse("stream-of-the-rival");
    const rival = OrganizationIdSchema.parse("rival");
    await plan(app, stream, oneStep);
    await app.store.transaction((tx) =>
      handleCommand(app, tx, { ...fromOwner("plan-the-rival"), organization: rival }, ofRival, {
        type: "PlanStream",
        intent: "Sell books too",
        plan: oneStep,
      }),
    );
    await stopQueue(app, { ...TEST_PROJECT, organization: rival });
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect((await statusOf(app, ofRival)).status).toBe("ready");
  });

  it("are left by the streams of each stopped project, and one whose stop is over goes on alone", async () => {
    const app = withBlogBesideShop(testApplication({}));
    for (const project of [TEST_PROJECT, BLOG]) await stopQueue(app, project);
    await plan(app, stream, oneStep);
    await planInBlog(app);
    await runUntilIdle(app);
    expect(app.world.log).toEqual([]);

    await endStopOfQueue(app, BLOG);
    await runUntilIdle(app);
    expect((await statusOf(app, ofBlog)).status).toBe("merged");
    expect((await statusOf(app, stream)).status).toBe("ready");
  });
});
