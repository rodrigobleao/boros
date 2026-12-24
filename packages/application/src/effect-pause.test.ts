import { MS_PER_SECOND, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { workUntilTold } from "./front.ts";
import { nextWake, runUntilIdle, startReadyStreams } from "./run.ts";
import { handClock } from "./testing/clocks.ts";
import { TEST_POLICY, testApplication } from "./testing/fakes.ts";
import { oneStep, plan, statusOf, stream, tell, until } from "./testing/requests.ts";
import { RecordedTroubles } from "./testing/troubles.ts";
import { spoil } from "./testing/unreadable.ts";

const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;

const FIRST_PAUSE_MS = TEST_POLICY.effectTries.firstPauseSeconds * MS_PER_SECOND;
const SECOND_PAUSE_MS = 2 * FIRST_PAUSE_MS;

/** An application whose every seal fails, on a clock that only the test moves, and how many seals were tried. */
function sealsThatFail(policy = TEST_POLICY) {
  const clock = handClock();
  const troubles = new RecordedTroubles();
  const app = testApplication({ clock, policy, troubles });
  const tries = { seals: 0 };
  app.world.seal = async () => {
    tries.seals += 1;
    throw new Error("the disk is full");
  };
  return { app, clock, troubles, tries };
}

const pendingOf = (app: ReturnType<typeof testApplication>) =>
  app.store.transaction((tx) => tx.pendingEffects());

describe("an effect that failed", () => {
  it("is not tried again before its pause is over, and is tried once it is", async () => {
    const { app, clock, tries } = sealsThatFail();
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(tries.seals).toBe(1);

    clock.advance(FIRST_PAUSE_MS - 1);
    await runUntilIdle(app);
    expect(tries.seals).toBe(1);

    clock.advance(1);
    await runUntilIdle(app);
    expect(tries.seals).toBe(2);
  });

  it("waits longer before each try than before the one before", async () => {
    const { app, clock, tries } = sealsThatFail();
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    clock.advance(FIRST_PAUSE_MS);
    await runUntilIdle(app);
    expect(tries.seals).toBe(2);

    clock.advance(SECOND_PAUSE_MS - 1);
    await runUntilIdle(app);
    expect(tries.seals).toBe(2);

    clock.advance(1);
    await runUntilIdle(app);
    expect(tries.seals).toBe(3);
  });

  it("keeps the instant of its next try in the store, and boros wakes for it, not at it", async () => {
    const { app, clock } = sealsThatFail();
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const failedAt = clock.now();

    expect(await pendingOf(app)).toMatchObject([
      { effect: { kind: "SealStep" }, retryAt: failedAt + FIRST_PAUSE_MS },
    ]);
    expect(await nextWake(app)).toBe(failedAt + FIRST_PAUSE_MS);
    clock.advance(FIRST_PAUSE_MS);
    expect(await nextWake(app)).toBeUndefined();
  });

  it("parks the stream for that after its last try, and is tried no more", async () => {
    const { app, clock, troubles, tries } = sealsThatFail();
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    clock.advance(FIRST_PAUSE_MS);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("sealing");

    clock.advance(SECOND_PAUSE_MS);
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "effect_failed",
      detail: "the disk is full",
    });
    expect(tries.seals).toBe(3);
    expect(await pendingOf(app)).toEqual([]);
    expect(troubles.told).toEqual([]);
  });

  it("is tried again at once, and given up within one pass, under a policy whose first pause is nothing", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, effectTries: { firstPauseSeconds: 0 } });
    const { app, tries } = sealsThatFail(policy);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(tries.seals).toBe(3);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
  });
});

describe("a run whose report cannot be read", () => {
  it("fails its effect at every try, and is never started again: the stream is told why", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    const why = "The report of the run cannot be read. Its folder is /data/runs/books/1.";
    let looked = 0;
    app.world.resume = async () => {
      looked += 1;
      throw new Error(why);
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(await pendingOf(app)).toMatchObject([
      { effect: { kind: "ExecuteRun" }, retryAt: clock.now() + FIRST_PAUSE_MS },
    ]);

    clock.advance(FIRST_PAUSE_MS);
    await runUntilIdle(app);
    clock.advance(SECOND_PAUSE_MS);
    await runUntilIdle(app);

    const parked = { status: "parked", reason: "effect_failed", detail: why };
    expect(await statusOf(app, stream)).toMatchObject(parked);
    expect(looked).toBe(3);
    expect(app.world.requests).toEqual([]);
  });
});

describe("a boros that works until it is told to stop", () => {
  it("sleeps until an effect that failed is tried again, and then tries it", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    const seal = app.world.seal.bind(app.world);
    let tries = 0;
    app.world.seal = async (project, id, label) => {
      if (++tries === 1) throw new Error("the disk is busy");
      return seal(project, id, label);
    };
    await plan(app, stream, oneStep);
    const waits: unknown[] = [];

    await workUntilTold(app, {
      before: () => {},
      wait: (ms) => {
        waits.push(ms);
        if (ms !== undefined) clock.advance(ms);
        return ms !== undefined;
      },
    });

    expect(waits).toEqual([FIRST_PAUSE_MS, undefined]);
    expect(tries).toBe(2);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("the notice that a stream is over, when nobody receives it", () => {
  it("is given up only after its pauses, and only then said as a trouble", async () => {
    const clock = handClock();
    const troubles = new RecordedTroubles();
    const app = testApplication({ clock, troubles });
    let tries = 0;
    app.world.onNotice = () => {
      tries += 1;
      throw new Error("the receiver is gone");
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(tries).toBe(1);

    clock.advance(FIRST_PAUSE_MS);
    await runUntilIdle(app);
    clock.advance(SECOND_PAUSE_MS - 1);
    await runUntilIdle(app);
    expect(tries).toBe(2);
    expect(troubles.told).toEqual([]);
    expect(await pendingOf(app)).toHaveLength(1);

    clock.advance(1);
    await runUntilIdle(app);
    expect(tries).toBe(3);
    expect(troubles.told).toHaveLength(1);
    expect(await pendingOf(app)).toEqual([]);
  });
});

/** A stream whose run fails until it parks for that, and whose notice of the park fails once: it waits for its next try. */
async function parkedWithItsNoticeWaiting() {
  const clock = handClock();
  const app = testApplication({ clock });
  const runtime = { away: true };
  app.world.onRun = () => {
    if (runtime.away) throw new Error("The runtime did not answer.");
    return new Promise<never>(() => {});
  };
  let notices = 0;
  app.world.onNotice = () => {
    if (++notices === 1) throw new Error("the receiver is away");
  };
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  clock.advance(FIRST_PAUSE_MS);
  await runUntilIdle(app);
  clock.advance(SECOND_PAUSE_MS);
  await runUntilIdle(app);
  expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
  expect(await pendingOf(app)).toMatchObject([{ effect: { kind: "Announce", ending: "parked" } }]);
  runtime.away = false;
  return { app, clock };
}

describe("the notice of a park that waits for its next try", () => {
  it("is given up once the owner takes the stream up again, and holds back none of its work", async () => {
    const { app } = await parkedWithItsNoticeWaiting();
    const tried = app.world.requests.length;

    await tell(app, stream, { type: "ResumeStream" });
    const working = runUntilIdle(app);
    await until(() => app.world.requests.length === tried + 1);
    expect(await pendingOf(app)).toMatchObject([{ effect: { kind: "ExecuteRun" } }]);

    await tell(app, stream, cancel);
    await working;
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });
    // The park that was taken back is not told: only the end that holds is, once.
    expect(app.world.notices).toMatchObject([{ ending: "parked", reason: "cancelled" }]);
    expect(await pendingOf(app)).toEqual([]);
  });

  it("is the only one given up: the notices and the work of the other streams stay as they are", async () => {
    const { app } = await parkedWithItsNoticeWaiting();
    const ended = StreamIdSchema.parse("stream-2");
    const waiting = StreamIdSchema.parse("stream-3");
    app.world.onNotice = (notice) => {
      if (notice.stream === ended) throw new Error("the receiver is away");
    };
    app.world.onRun = () => ({ kind: "succeeded", summary: "done" });
    await plan(app, ended, oneStep);
    await runUntilIdle(app);
    await plan(app, waiting, oneStep);
    await startReadyStreams(app);

    await tell(app, stream, { type: "ResumeStream" });

    const pending = await pendingOf(app);
    expect(pending.map((each) => [each.stream, each.effect.kind])).toEqual([
      [ended, "Announce"],
      [waiting, "ExecuteRun"],
    ]);
  });

  it("is told when the stream stays parked: only being taken up again gives it up", async () => {
    const { app, clock } = await parkedWithItsNoticeWaiting();
    clock.advance(FIRST_PAUSE_MS);
    await runUntilIdle(app);
    expect(app.world.notices).toMatchObject([{ ending: "parked", reason: "effect_failed" }]);
    expect(await pendingOf(app)).toEqual([]);
  });
});

describe("an effect that fails for a stream whose log cannot be read", () => {
  it("is counted and waits for its pauses like any other, and is given up after its tries: the others go on", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    const other = StreamIdSchema.parse("stream-2");
    app.world.onRun = (request) => {
      if (request.workspace.stream === stream) throw new Error("The runtime did not answer.");
      return { kind: "succeeded", summary: "done" };
    };
    await plan(app, stream, oneStep);
    await plan(app, other, oneStep);
    await startReadyStreams(app);
    await spoil(app.store, stream);

    await runUntilIdle(app);
    expect((await statusOf(app, other)).status).toBe("merged");
    expect(await pendingOf(app)).toMatchObject([{ stream, retryAt: clock.now() + FIRST_PAUSE_MS }]);
    expect(app.world.requests.filter((request) => request.workspace.stream === stream)).toHaveLength(1);

    clock.advance(FIRST_PAUSE_MS);
    await runUntilIdle(app);
    clock.advance(SECOND_PAUSE_MS);
    await runUntilIdle(app);
    expect(app.world.requests.filter((request) => request.workspace.stream === stream)).toHaveLength(3);
    expect(await pendingOf(app)).toEqual([]);
  });
});
