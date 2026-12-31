import { MAX_SUMMARY_CHARS, MS_PER_MINUTE, NO_USAGE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { nextWake, runUntilIdle } from "../service/run.ts";
import { CALLS_OF_A_RUN } from "../testing/calls.ts";
import { handClock, sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { type FakeEnding, FakeWorld, TEST_POLICY, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { historyOf, oneStep, open, plan, statusOf, stream } from "../testing/requests.ts";
import { RecordedTroubles } from "../testing/troubles.ts";

const ABOUT = "the runtime fake";
const SAID = "spawn claude ENOENT";
const TOLD = `The runtime fake could not be opened, and its runs wait: ${SAID}`;
const UNOPENED: FakeEnding = { kind: "postponed", why: SAID, unopened: true };

/** The interval of the test policy, after which a runtime that said nothing is asked again. */
const RETRY_MS = TEST_POLICY.quota.retryMinutes * MS_PER_MINUTE;

/** A world whose runtime cannot be started for the first runs asked of it, and opens after them. */
function failingToOpen(times: number): FakeWorld {
  const world = new FakeWorld();
  let asked = 0;
  world.onRun = () => (asked++ < times ? UNOPENED : { kind: "succeeded", summary: "done" });
  return world;
}

describe("a run whose runtime did not open", () => {
  it("leaves its stream waiting for the interval of the policy, with no attempt spent", async () => {
    const clock = handClock();
    const app = testApplication({ clock, world: failingToOpen(1) });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({
      status: "ready",
      attempt: 1,
      hold: { until: clock.now() + RETRY_MS },
    });
    expect(await nextWake(app)).toBe(clock.now() + RETRY_MS);
    const types = (await historyOf(app, stream)).map((event) => event.body.type);
    expect(types).toContain("RunPostponed");
    expect(types).not.toContain("RunFailed");
  });

  it("spends no attempt when it was put off midway for a folder that leads elsewhere, and counts what it consumed", async () => {
    const world = new FakeWorld();
    const troubles = new RecordedTroubles();
    const why = "/caches/pnpm: put the folder back at /caches/pnpm.";
    world.onRun = () => ({ kind: "postponed", why, unopened: true });
    world.usage = { ...NO_USAGE, turns: 1, costMicroUsd: 4_200 };
    const app = testApplication({ clock: handClock(), world, troubles });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "ready", attempt: 1 });
    expect((await historyOf(app, stream)).map(({ body }) => body)).toContainEqual(
      expect.objectContaining({ type: "RunPostponed", why, usage: world.usage }),
    );
    expect(troubles.ofRuntimes).toEqual([
      { about: ABOUT, wrong: [`The runtime fake could not be opened, and its runs wait: ${why}`] },
    ]);
  });

  it("is tried again with the same hands, and the ladder does not climb", async () => {
    const clock = handClock();
    const policy = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });
    const app = testApplication({ clock, policy, world: failingToOpen(3) });
    await plan(app, stream, oneStep);
    for (let tries = 0; tries < 3; tries++) {
      await runUntilIdle(app);
      clock.advance(RETRY_MS);
    }
    await runUntilIdle(app);

    expect(app.world.log.filter((line) => line.startsWith("run"))).toEqual(
      Array.from({ length: 4 }, () => "run stream-1 step 0 attempt 1"),
    );
    expect(app.world.requests.map((request) => request.route)).toEqual(
      Array.from({ length: 4 }, () => TEST_POLICY.routes.implement),
    );
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is told as a trouble of that runtime, in the words of the system", async () => {
    const troubles = new RecordedTroubles();
    const app = testApplication({ clock: handClock(), troubles, world: failingToOpen(1) });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(troubles.ofRuntimes).toEqual([{ about: ABOUT, wrong: [TOLD] }]);
  });

  it("is told on one short line, whatever the system wrote over many", async () => {
    const troubles = new RecordedTroubles();
    const app = testApplication({ clock: handClock(), troubles });
    const stderr = `exited with code 3. stderr: line one\n  line two\n${"more of it ".repeat(100)}`;
    app.world.onRun = () => ({ kind: "postponed", why: stderr, unopened: true });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const [told] = troubles.ofRuntimes.flatMap((each) => each.wrong);
    expect(told).toMatch(
      /^The runtime fake could not be opened, and its runs wait: exited with code 3\. stderr: line one line two more of it /,
    );
    expect(told).toMatch(/ \[cut\]$/);
    expect(told).toHaveLength(MAX_SUMMARY_CHARS);
  });

  it("is told without the line break that ends what the system wrote", async () => {
    const troubles = new RecordedTroubles();
    const app = testApplication({ clock: handClock(), troubles });
    app.world.onRun = () => ({ kind: "postponed", why: `\n${SAID}\n`, unopened: true });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(troubles.ofRuntimes).toEqual([{ about: ABOUT, wrong: [TOLD] }]);
  });

  it("is told as over by the next run that opens the runtime", async () => {
    const clock = handClock();
    const troubles = new RecordedTroubles();
    const app = testApplication({ clock, troubles, world: failingToOpen(1) });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    clock.advance(RETRY_MS);
    await runUntilIdle(app);

    expect(troubles.ofRuntimes).toEqual([
      { about: ABOUT, wrong: [TOLD] },
      { about: ABOUT, wrong: [] },
    ]);
  });

  it("is told for a planner whose runtime did not open, too", async () => {
    const troubles = new RecordedTroubles();
    const app = testApplication({ clock: handClock(), troubles });
    app.world.onPlan = () => UNOPENED;
    await open(app, stream);
    await runUntilIdle(app);

    expect(troubles.ofRuntimes).toEqual([{ about: ABOUT, wrong: [TOLD] }]);
    expect(app.world.log).toEqual(["plan stream-1"]);
  });
});

describe("a run whose runtime opened and refused the work for its quota", () => {
  it("waits as one that did not open, and tells no trouble of the runtime", async () => {
    const troubles = new RecordedTroubles();
    const app = testApplication({ clock: handClock(), troubles });
    app.world.onRun = () => ({ kind: "postponed", why: "Claude is out of quota." });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("ready");
    expect(troubles.ofRuntimes).toEqual([{ about: ABOUT, wrong: [] }]);
  });
});

describe("a run whose runtime opened and then failed", () => {
  it("is a failed attempt, and tells no trouble of the runtime", async () => {
    const troubles = new RecordedTroubles();
    const app = testApplication({ troubles });
    app.world.onRun = ({ attempt }) =>
      attempt === 1 ? { kind: "failed", why: "the agent gave up" } : { kind: "succeeded", summary: "done" };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(app.world.log.filter((line) => line.startsWith("run"))).toEqual([
      "run stream-1 step 0 attempt 1",
      "run stream-1 step 0 attempt 2",
    ]);
    expect(troubles.ofRuntimes).toEqual([
      { about: ABOUT, wrong: [] },
      { about: ABOUT, wrong: [] },
    ]);
  });
});

const CALLS_UNTIL_PUT_OFF = CALLS_OF_A_RUN;

describe("the process dying at any call, with a runtime that did not open", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const calls = await callsIn(
      testApplication({ clock: handClock(), world: failingToOpen(1) }),
      async (app) => {
        await plan(app, stream, oneStep);
        await runUntilIdle(app);
      },
    );
    expect(calls).toBe(CALLS_UNTIL_PUT_OFF);
  });

  it.each(everyDeath(CALLS_UNTIL_PUT_OFF))(
    "at call $atCall, $moment it took effect: the trouble is told by the process that started the run, and only by it",
    async (death) => {
      const store = new MemoryStore();
      const clock = handClock();
      const world = failingToOpen(1);
      const first = new RecordedTroubles();
      const dying = mortal(
        testApplication({ store, world, clock, troubles: first, ids: sequentialIds("first") }),
        death,
      );
      await plan(dying.app, stream, oneStep);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();
      const startedBefore = world.requests.length;

      const second = new RecordedTroubles();
      const survivor = testApplication({
        store,
        world,
        clock,
        troubles: second,
        ids: sequentialIds("second"),
      });
      await runUntilIdle(survivor);

      expect(world.requests).toHaveLength(1);
      expect(second.ofRuntimes).toEqual(startedBefore === 0 ? [{ about: ABOUT, wrong: [TOLD] }] : []);
      expect(await statusOf(survivor, stream)).toMatchObject({
        status: "ready",
        attempt: 1,
        hold: { until: clock.now() + RETRY_MS },
      });
    },
  );
});
