import { type GateOutcome, InstantSchema, MS_PER_MINUTE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../../project/project.ts";
import { handClock } from "../../testing/clocks.ts";
import { TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { REVIEW } from "../../testing/invalid-requests.ts";
import { ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import { liftPauseOn, pauseAndEndWorkOn, pauseOn } from "../../testing/pauses-given.ts";
import { oneStep, open, plan, statusOf, stream, until } from "../../testing/requests.ts";
import {
  givePlace,
  HALF_DONE,
  pendingOf,
  placeGivenIn,
  runAtWork,
  typesOf,
} from "../../testing/sessions-at-work.ts";
import {
  endStopOfQueue,
  leaveRunAskedByDeadProcess,
  readStopsOf,
  stopQueue,
} from "../../testing/stopped-queues.ts";
import { runUntilIdle, startReadyStreams } from "../run.ts";

const NEVER_BEGAN = { type: "PlaceGiven", step: 0, attempt: 1, agentBegan: false };
const project = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  setup: [{ name: "install", command: ["install-the-packages"] }],
});
const second = StreamIdSchema.parse("stream-2");
const isSetup = (id: string) => id.endsWith("-setup");

function setupsOf({ world }: TestApplication, id = stream): number {
  return world.rounds.filter(({ ref }) => ref.stream === id && isSetup(ref.id)).length;
}

describe("an order to give a place that comes during the setup of the workspace", () => {
  it("cuts the setup short, and the stream waits for the same run as before and neither parks nor starts an agent for it", async () => {
    const app = testApplication({ project });
    let setups = 0;
    app.world.onGates = ({ ref }) =>
      isSetup(ref.id) && setups++ === 0 ? new Promise(() => {}) : { kind: "passed" };
    await plan(app, stream, oneStep);
    const working = runUntilIdle(app);
    await until(() => setups === 1);
    const [cut] = await pendingOf(app);
    await givePlace(app);
    await until(async () => (await typesOf(app)).filter((type) => type === "RunStarted").length === 2);
    const [again] = await pendingOf(app);
    await working;

    expect(await placeGivenIn(app)).toEqual(NEVER_BEGAN);
    expect(again?.id).not.toBe(cut?.id);
    expect(again?.effect).toEqual({ ...cut?.effect, ask: expect.any(Number) });
    expect(again?.effect).not.toHaveProperty("continues");
    expect(app.world.opened).toEqual(["prepare stream-1", "prepare stream-1"]);
    expect(app.world.requests).toHaveLength(1);
    expect(setupsOf(app)).toBe(2);
    expect(await typesOf(app)).not.toContain("SetupCouldNotRun");
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("does not count toward stopping the queue, though the command of the setup of two streams says that it was ended", async () => {
    const app = testApplication({ project });
    const cut = new Map<string, (outcome: GateOutcome) => void>();
    app.world.onGates = ({ ref }) => {
      if (!isSetup(ref.id) || cut.has(ref.stream)) return { kind: "passed" };
      return new Promise((resolve) => cut.set(ref.stream, resolve));
    };
    for (const id of [stream, second]) await plan(app, id, oneStep);
    const working = runUntilIdle(app);
    for (const id of [stream, second]) {
      await until(() => cut.has(id));
      app.world.stop = async () =>
        cut.get(id)?.({ kind: "could_not_run", gate: "install", detail: "ended by a signal" });
      await givePlace(app, id);
      await until(async () => (await placeGivenIn(app, id)) !== undefined);
      expect(await placeGivenIn(app, id)).toEqual(NEVER_BEGAN);
    }
    await working;
    expect(await readStopsOf(app)).toEqual([]);
    for (const id of [stream, second]) expect((await statusOf(app, id)).status).toBe("merged");
  });
});

describe("an order to give a place that comes to a review put off by its runtime", () => {
  it("is refused while the hold lasts, and taken once it is over though its agent did not begin", async () => {
    const clock = handClock();
    const app = testApplication({ clock, policy: REVIEW.policy });
    const until = InstantSchema.parse(clock.now() + MS_PER_MINUTE);
    app.world.onReview = () => ({ kind: "postponed", why: "Out of quota.", until });
    await REVIEW.start(app);
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "reviewing", hold: { until } });
    expect(await givePlace(app)).toMatchObject({ kind: "rejected" });

    clock.advance(MS_PER_MINUTE);
    expect(await givePlace(app)).toMatchObject({ kind: "accepted" });
    app.world.onReview = () => ({ verdict: "approve", findings: [] });
    await runUntilIdle(app);
    expect(await placeGivenIn(app)).toMatchObject({ work: "review", agentBegan: false });
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("an order that comes before a run was ever started", () => {
  it("opens no workspace and starts no setup and no agent, though nothing outside refuses it", async () => {
    const app = testApplication({ project });
    await leaveRunAskedByDeadProcess(app);
    const [asked] = await pendingOf(app);
    await givePlace(app);
    app.world.stopped.length = 0;
    await runUntilIdle(app);

    expect(await placeGivenIn(app)).toEqual(NEVER_BEGAN);
    expect(app.world.opened).toEqual(["prepare stream-1"]);
    expect(setupsOf(app)).toBe(1);
    expect(app.world.requests.map(({ run }) => run.id)).not.toContain(asked?.id);
    expect(app.world.requests).toHaveLength(1);
  });

  it("opens no workspace for a planning either", async () => {
    const app = testApplication({});
    await open(app, stream);
    await startReadyStreams(app);
    await givePlace(app);
    await runUntilIdle(app);
    expect(await placeGivenIn(app)).toMatchObject({ work: "planning", agentBegan: false });
    const openedByPlanningAndRun = ["prepare stream-1", "prepare stream-1", "prepare stream-1"];
    expect(app.world.opened).toEqual(openedByPlanningAndRun);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("starts no agent either when it comes while the setup passes", async () => {
    const app = testApplication({ project });
    let orders = 0;
    app.world.onGates = async ({ ref }) => {
      if (isSetup(ref.id) && orders++ === 0) {
        app.world.stop = async () => {};
        await givePlace(app);
      }
      return { kind: "passed" };
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(await placeGivenIn(app)).toEqual(NEVER_BEGAN);
    expect(app.world.requests).toHaveLength(1);
    expect(app.world.opened).toEqual(["prepare stream-1", "prepare stream-1"]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("an order to give a place that comes after a pause", () => {
  it("finds that no agent began when the pause came during the setup, and the next start is as clean as that one", async () => {
    const app = testApplication({ project });
    let setups = 0;
    app.world.onGates = async ({ ref }) => {
      if (isSetup(ref.id) && setups++ === 0) await pauseOn(app, ON_SHOP);
      return { kind: "passed" };
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(app.world.requests).toEqual([]);
    await givePlace(app);
    await runUntilIdle(app);
    expect(await placeGivenIn(app)).toEqual(NEVER_BEGAN);

    await liftPauseOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(app.world.opened).toEqual(["prepare stream-1", "prepare stream-1"]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("finds that the agent began when the pause ended its session, and goes on from what it left", async () => {
    const { app, working } = await runAtWork();
    await pauseAndEndWorkOn(app, ON_SHOP);
    await working;
    await givePlace(app);
    await runUntilIdle(app);
    expect(await placeGivenIn(app)).toMatchObject({ agentBegan: true });

    await liftPauseOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.memory.trunkFile(HALF_DONE)).toBe("half\n");
  });
});

const HELD_BACK = [
  { by: "a stopped queue", hold: stopQueue, release: endStopOfQueue },
  {
    by: "a pause",
    hold: (app: TestApplication) => pauseOn(app, ON_SHOP),
    release: (app: TestApplication) => liftPauseOn(app, ON_SHOP),
  },
] as const;

describe.each(HELD_BACK)("a stream told to give its place under $by", ({ hold, release }) => {
  it("has its last word heard, starts nothing, and goes on once the hold is over", async () => {
    const app = testApplication({});
    await leaveRunAskedByDeadProcess(app);
    await hold(app);
    await runUntilIdle(app);
    expect(await pendingOf(app)).toHaveLength(1);

    await givePlace(app);
    await runUntilIdle(app);
    expect(await placeGivenIn(app)).toEqual(NEVER_BEGAN);
    expect((await statusOf(app, stream)).status).toBe("ready");
    expect(app.world.requests).toEqual([]);

    await release(app);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("has the last word of its run at work recorded, with its session", async () => {
    const { app, working, run } = await runAtWork();
    await hold(app);
    await givePlace(app);
    await working;
    expect(await placeGivenIn(app)).toMatchObject({ agentBegan: true, session: `session-of-${run.run.id}` });
    expect((await statusOf(app, stream)).status).toBe("ready");

    await release(app);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.memory.trunkFile(HALF_DONE)).toBe("half\n");
  });
});
