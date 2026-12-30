import { InstantSchema, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { positionsInEntryLine } from "../../merge/entry-line.ts";
import { nextWake, runUntilIdle, startReadyStreams } from "../../service/run.ts";
import { eventTypesOf } from "../../testing/after.ts";
import { failToReachRemote, stopStreamOutsideItsWork } from "../../testing/beside-lasting-run.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { DONE } from "../../testing/endings.ts";
import {
  ChecksAnsweredByHand,
  entriesInOrder,
  first,
  second,
  workUntilForgeAskedAboutEach,
} from "../../testing/entry-line.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import {
  expectNothingGoesOn,
  liftPauseOn,
  pauseOn,
  readWhatPauseKeeps,
  shopBesideBlogWithHandClock,
} from "../../testing/pauses-given.ts";
import { historyOf, oneStep, plan, statusOf, stream, until } from "../../testing/requests.ts";
import { leaveRunAskedByDeadProcess, ofBlog, planInBlog } from "../../testing/stopped-queues.ts";

const HOLD_MS = 5 * MS_PER_MINUTE;
const REVISIT_MS = 10 * MS_PER_MINUTE;
const ONE_PLACE = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });

function holdRuntimeUntil(app: TestApplication, until: number): void {
  const instant = InstantSchema.parse(until);
  app.world.onRun = () =>
    app.clock.now() < until ? { kind: "postponed", why: "out of quota", until: instant } : DONE;
}

describe("what waits for an instant, under a pause", () => {
  it("is a stream whose runtime is on hold: it wakes nobody, and starts once when the pause is lifted after the hold", async () => {
    const { app, clock } = shopBesideBlogWithHandClock();
    holdRuntimeUntil(app, clock.now() + HOLD_MS);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    await pauseOn(app, ON_SHOP);
    await expectNothingGoesOn(app);
    clock.advance(HOLD_MS);
    await expectNothingGoesOn(app);

    await liftPauseOn(app, ON_SHOP);
    expect(await nextWake(app)).toBe(clock.now());
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([stream]);
    expect(app.world.requests).toHaveLength(2);
  });

  it("is a stream that stopped outside its work: it is taken up once, at once, when the pause is lifted", async () => {
    const { app, clock } = shopBesideBlogWithHandClock();
    await stopStreamOutsideItsWork(app, clock);
    await pauseOn(app, ON_SHOP);
    await expectNothingGoesOn(app);
    clock.advance(3 * REVISIT_MS);
    await expectNothingGoesOn(app);

    app.world.onIntegrate = () => undefined;
    await liftPauseOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    const resumes = (await eventTypesOf(app, stream)).filter((type) => type === "StreamResumed");
    expect(resumes).toHaveLength(1);
  });

  it("is an effect that failed before it: its next try waits, and its count stays", async () => {
    const { app, clock } = shopBesideBlogWithHandClock();
    app.world.onIntegrate = failToReachRemote;
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect((await readWhatPauseKeeps(app)).failures).toEqual([1]);
    await pauseOn(app, ON_SHOP);
    await expectNothingGoesOn(app);
    clock.advance(REVISIT_MS);
    await expectNothingGoesOn(app);

    app.world.onIntegrate = () => undefined;
    await liftPauseOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([stream]);
  });

  it("is not the notice that a stream is over, which is tried again at its pace", async () => {
    const { app, clock } = shopBesideBlogWithHandClock();
    app.world.onNotice = failToReachRemote;
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    await pauseOn(app, ON_SHOP);
    const retryAt = await nextWake(app);
    expect(retryAt).toBeGreaterThan(clock.now());
    clock.advance(Number(retryAt) - clock.now());
    await runUntilIdle(app);
    expect((await readWhatPauseKeeps(app)).failures).toEqual([2, 0]);

    app.world.onNotice = () => {};
    clock.advance(REVISIT_MS);
    await runUntilIdle(app);
    expect(app.world.notices).toHaveLength(1);
  });

  it("is the end of the hold of a paused stream while a stream of another project waits for that runtime", async () => {
    const { app, clock } = shopBesideBlogWithHandClock();
    const until = clock.now() + HOLD_MS;
    holdRuntimeUntil(app, until);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    await pauseOn(app, ON_SHOP);
    await planInBlog(app);
    await runUntilIdle(app);
    expect(await eventTypesOf(app, ofBlog)).toEqual(["StreamPlanned"]);
    expect(await nextWake(app)).toBe(until);
    clock.advance(HOLD_MS);
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([ofBlog]);
    expect(await nextWake(app)).toBeUndefined();
  });

  it("is no hold of a paused stream that lets no stream of another project go on, though a later one does", async () => {
    const routes = { ...TEST_POLICY.routes, review: { runtime: "other-family" } };
    const { app, clock } = shopBesideBlogWithHandClock(PolicySchema.parse({ ...TEST_POLICY, routes }));
    const [ofReview, ofRun] = [clock.now() + HOLD_MS, clock.now() + 2 * HOLD_MS];
    app.world.onChange = () => ({ paths: ["package.json"], lines: 12 });
    const until = InstantSchema.parse(ofReview);
    app.world.onReview = () => ({ kind: "postponed", why: "out of quota", until });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "reviewing", hold: { until } });
    holdRuntimeUntil(app, ofRun);
    await plan(app, second, oneStep);
    await runUntilIdle(app);
    await pauseOn(app, ON_SHOP);
    expect(await nextWake(app)).toBeUndefined();
    await planInBlog(app);
    await runUntilIdle(app);
    expect(await eventTypesOf(app, ofBlog)).toEqual(["StreamPlanned"]);
    expect(await nextWake(app)).toBe(ofRun);
  });
});

describe("a stream of another project, beside a paused one", () => {
  it("goes on in the one place, which a paused run that nobody carries out does not hold", async () => {
    const { app } = shopBesideBlogWithHandClock(ONE_PLACE);
    await leaveRunAskedByDeadProcess(app);
    await pauseOn(app, ON_SHOP);
    await planInBlog(app);
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([ofBlog]);
    await expectNothingGoesOn(app);

    await liftPauseOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([ofBlog, stream]);
  });

  it("waits for that place while the run that was under way as the pause was given goes on", async () => {
    const { app } = shopBesideBlogWithHandClock(ONE_PLACE);
    const run = Promise.withResolvers<typeof DONE>();
    app.world.onRun = ({ workspace }) => (workspace.stream === stream ? run.promise : DONE);
    await plan(app, stream, oneStep);
    const working = runUntilIdle(app);
    await until(() => app.world.requests.length === 1);
    await pauseOn(app, ON_SHOP);
    await planInBlog(app);
    expect(await startReadyStreams(app, undefined, new Set([stream]))).toBe(0);
    run.resolve(DONE);
    await working;
    expect(entriesInOrder(app)).toEqual([ofBlog]);
  });
});

describe("the line to the trunk, under a pause", () => {
  it("keeps its first and its places, and each enters in its turn once the pause is lifted", async () => {
    const checks = new ChecksAnsweredByHand();
    const app = testApplication({ project: PROJECT_CHECKED_ONCE_WHOLE, checks });
    const work = await workUntilForgeAskedAboutEach(app, checks, [first, second], [second, first]);
    app.world.memory.repository.land("notes.txt", "from elsewhere\n");
    for (const question of [0, 1]) checks.answerQuestion(question);
    await checks.untilAsked(3);
    const streams = async () =>
      Promise.all([first, second].map(async (id) => ({ id, history: await historyOf(app, id) })));
    const readLine = async () =>
      positionsInEntryLine(
        app,
        await Promise.all(
          (await streams()).map(async (each) => ({ ...each, state: await statusOf(app, each.id) })),
        ),
      );
    const line = await readLine();
    expect(line.get(second)).toEqual({ position: 1, streamsInLine: 2 });

    await pauseOn(app, ON_SHOP);
    const kept = await readWhatPauseKeeps(app);
    checks.passAllFromNowOn();
    await work.working;
    expect(await readWhatPauseKeeps(app)).toEqual(kept);
    expect(await readLine()).toEqual(line);

    await liftPauseOn(app, ON_SHOP);
    expect(await readLine()).toEqual(line);
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([second, first]);
  });
});
