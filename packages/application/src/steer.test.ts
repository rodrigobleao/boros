import { PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { dispatch } from "./dispatch.ts";
import { runUntilIdle, startReadyStreams } from "./run.ts";
import { handClock } from "./testing/clocks.ts";
import { type FakeEnding, TEST_POLICY, testApplication } from "./testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell, twoSteps, until } from "./testing/requests.ts";

const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
const resume = { type: "ResumeStream" } as const;

/** A run that goes on until something ends it: what an agent at work looks like from here. */
const atWork = () => new Promise<FakeEnding>(() => {});

const pendingOf = (app: ReturnType<typeof testApplication>) =>
  app.store.transaction((tx) => tx.pendingEffects());

describe("a stream that is cancelled while an agent works on it", () => {
  it("has its run stopped, is parked saying why with what the run consumed, and is told to the outside", async () => {
    const app = testApplication({});
    app.world.onRun = atWork;
    await plan(app, stream, twoSteps);
    const working = runUntilIdle(app);
    await until(() => app.world.requests.length === 1);

    expect(await tell(app, stream, cancel)).toMatchObject({ kind: "accepted" });
    await working;

    const [run] = app.world.requests;
    expect(app.world.stopped).toEqual([
      { kind: "gates", ref: { stream, id: `${run?.run.id}-setup` } },
      { kind: "run", ref: run?.run },
    ]);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "cancelled",
      detail: "The feature was dropped.",
      at: { status: "running", step: 0, spentMicroUsd: app.world.usage.costMicroUsd },
    });
    expect((await historyOf(app, stream)).map((event) => event.body.type)).toEqual([
      "StreamPlanned",
      "RunStarted",
      "StreamStopping",
      "WorkStopped",
      "StreamParked",
    ]);
    expect(app.world.log).toEqual(["run stream-1 step 0 attempt 1"]);
    expect(app.world.notices).toMatchObject([
      {
        ending: "parked",
        reason: "cancelled",
        sessions: 1,
        usage: { costMicroUsd: app.world.usage.costMicroUsd },
      },
    ]);
    expect(await pendingOf(app)).toEqual([]);
  });

  it("is parked all the same, with nothing more spent on record, when its run does not listen and is ended", async () => {
    const app = testApplication({});
    app.world.onRun = atWork;
    app.world.listens = false;
    await plan(app, stream, oneStep);
    const working = runUntilIdle(app);
    await until(() => app.world.requests.length === 1);

    await tell(app, stream, cancel);
    expect((await statusOf(app, stream)).status).toBe("stopping");
    await working;

    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "cancelled",
      at: { status: "running", spentMicroUsd: 0 },
    });
    expect(app.world.requests).toHaveLength(1);
    expect(await pendingOf(app)).toEqual([]);
  });

  it("takes the report of a run that ended at the very moment it was cancelled as its last word, and goes no further", async () => {
    const app = testApplication({});
    let finish: (ending: FakeEnding) => void = () => {};
    app.world.onRun = () => new Promise<FakeEnding>((resolve) => (finish = resolve));
    // Nothing ends this run when it is told to stop: it is as if it had ended a moment before.
    const deaf = { ...app, underWay: { stop: async () => {}, list: () => app.world.list() } };
    await plan(app, stream, oneStep);
    const working = runUntilIdle(app);
    await until(() => app.world.requests.length === 1);

    await tell(deaf, stream, cancel);
    finish({ kind: "succeeded", summary: "done" });
    await working;

    expect((await statusOf(app, stream)).status).toBe("parked");
    expect((await historyOf(app, stream)).map((event) => event.body.type)).toEqual([
      "StreamPlanned",
      "RunStarted",
      "StreamStopping",
      "WorkStopped",
      "StreamParked",
    ]);
    // No gates and no commit: nobody waits for what the run did.
    expect(app.world.log).toEqual(["run stream-1 step 0 attempt 1"]);
  });

  it("is parked at once when its run waits for its next try after a failed one, and the run is not tried again", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    app.world.onRun = () => {
      throw new Error("The runtime did not answer.");
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(await pendingOf(app)).toMatchObject([
      { effect: { kind: "ExecuteRun" }, retryAt: expect.any(Number) },
    ]);

    clock.advance(1);
    await tell(app, stream, cancel);
    // The store holds that the try is due from the cancel on, so a boros that starts again sees it too.
    expect(await pendingOf(app)).toMatchObject([{ effect: { kind: "ExecuteRun" }, retryAt: clock.now() }]);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(app.world.requests).toHaveLength(1);
    expect(await pendingOf(app)).toEqual([]);
  });

  it("never starts a run that was picked up before the cancel and had not started yet", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await startReadyStreams(app);
    const [picked] = await pendingOf(app);
    if (!picked) throw new Error("The run was not asked for.");

    await tell(app, stream, cancel);
    await dispatch(app, picked);
    await runUntilIdle(app);

    expect(app.world.requests).toEqual([]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(await pendingOf(app)).toEqual([]);
  });
});

describe("a stream that is cancelled at another moment", () => {
  it("starts nothing when it had not started yet", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await tell(app, stream, cancel);
    await runUntilIdle(app);

    expect(app.world.log).toEqual([]);
    expect(app.world.stopped).toEqual([]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", at: { status: "ready" } });
  });

  it("has its gates ended when they were running", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await startReadyStreams(app);
    const [run] = await pendingOf(app);
    if (run) await dispatch(app, run);
    const [gates] = await pendingOf(app);
    expect(gates?.effect.kind).toBe("RunGates");

    await tell(app, stream, cancel);

    expect(app.world.stopped).toEqual([{ kind: "gates", ref: { stream, id: gates?.id } }]);
    expect(await pendingOf(app)).toMatchObject([{ effect: { kind: "Announce" } }]);
  });

  it("is refused when the stream is over, and then ends no work and gives up no effect", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(await tell(app, stream, cancel)).toMatchObject({
      kind: "rejected",
      rejection: { reason: "unexpected_command", status: "merged" },
    });
    expect(app.world.stopped).toEqual([]);
  });

  it("is refused while the stream enters the trunk, and the trunk then takes it", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await startReadyStreams(app);
    // The run, the gates, the commit and the look at the change: then the trunk is asked.
    for (let effects = 0; effects < 4; effects++) {
      const [next] = await pendingOf(app);
      if (next) await dispatch(app, next);
    }
    expect(await pendingOf(app)).toMatchObject([{ effect: { kind: "Integrate" } }]);

    expect(await tell(app, stream, cancel)).toMatchObject({
      kind: "rejected",
      rejection: { reason: "too_late", status: "integrating" },
    });
    expect(await pendingOf(app)).toMatchObject([{ effect: { kind: "Integrate" } }]);
    expect(app.world.stopped).toEqual([]);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("leaves the other streams as they were", async () => {
    const app = testApplication({ policy: PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 2 }) });
    const other = StreamIdSchema.parse("stream-2");
    app.world.onRun = (request) =>
      request.workspace.stream === stream ? atWork() : { kind: "succeeded", summary: "done" };
    await plan(app, stream, oneStep);
    await plan(app, other, oneStep);
    const working = runUntilIdle(app);
    await until(() => app.world.requests.some((request) => request.workspace.stream === stream));

    await tell(app, stream, cancel);
    await working;

    expect((await statusOf(app, other)).status).toBe("merged");
    expect(app.world.stopped.every((work) => work.ref.stream === stream)).toBe(true);
  });
});

describe("a stream that is taken up again", () => {
  it("goes on from the work of the run that was stopped, in its session, and reaches the trunk", async () => {
    const app = testApplication({});
    app.world.onRun = atWork;
    await plan(app, stream, oneStep);
    const working = runUntilIdle(app);
    await until(() => app.world.requests.length === 1);
    await tell(app, stream, cancel);
    await working;

    app.world.onRun = () => ({ kind: "succeeded", summary: "done" });
    expect(await tell(app, stream, resume)).toMatchObject({ kind: "accepted" });
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.opened).toEqual(["prepare stream-1", "reopen stream-1"]);
    const [stopped, again] = app.world.requests;
    expect(again?.brief.opening).toContain("An earlier run of this step was cut short.");
    // The run that goes on picks up the session that the stopped one left.
    expect(again?.session).toBe(`session-of-${stopped?.run.id}`);
    expect(again?.brief.followUp).toContain("You were cut short.");
    expect(app.world.notices.map((notice) => notice.ending)).toEqual(["parked", "merged"]);
  });

  it("gets its attempts anew after they ran out, with what the gate said", async () => {
    const app = testApplication({});
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "expected 2, got 3" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
    const runsBefore = app.world.requests.length;

    app.world.onGates = () => ({ kind: "passed" });
    await tell(app, stream, resume);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    const again = app.world.requests[runsBefore];
    expect(again).toMatchObject({ attempt: 1 });
    expect(again?.brief.opening).toContain("the check tests refused it");
    expect(again?.brief.opening).toContain("expected 2, got 3");
  });

  it("is refused while the stream is under way, and changes nothing then", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    expect(await tell(app, stream, resume)).toMatchObject({ kind: "rejected" });
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});
