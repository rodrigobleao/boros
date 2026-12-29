import { EffectIdSchema, MS_PER_DAY } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stopStrays } from "../../agent/work.ts";
import { runUntilIdle } from "../../service/run.ts";
import { handClock, sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { FakeWorld, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import {
  DAY,
  id,
  improving,
  measured,
  NOTHING,
  opened,
  PARKED,
  proposal,
  START_MS,
} from "../../testing/proposing.ts";
import { historyOf, oneStep, plan, until } from "../../testing/requests.ts";
import { propose } from "../propose.ts";

describe("a look at a project", () => {
  const none = async (improve: object = { perDay: 6, open: 4 }) => measured(improve, []);

  it("is not taken again on the day it found nothing worth asking, and is taken again the day after", async () => {
    const { app, project, clock, asked } = await none();
    expect(await propose(app, project)).toEqual(NOTHING);
    expect(await propose(app, project)).toEqual(NOTHING);
    clock.advance(MS_PER_DAY - 5_001);
    await propose(app, project);
    expect(asked()).toHaveLength(1);

    clock.advance(1);
    await propose(app, project);
    expect(asked().map((request) => request.run.id)).toEqual([
      `propose-${DAY}-0-1`,
      `propose-${DAY + 1}-0-1`,
    ]);
  });

  it("is taken again the same day once it opened a stream, under a name that says how many boros opened", async () => {
    const { app, project, asked } = await none();
    app.world.onPropose = (request) => ({
      proposals: request.run.id.endsWith("-0-1") ? [proposal("one", [PARKED])] : [],
    });
    expect(await propose(app, project)).toEqual(opened("improve-one"));
    expect(await propose(app, project)).toEqual(NOTHING);
    await propose(app, project);

    expect(asked().map((request) => request.run.id)).toEqual([`propose-${DAY}-0-1`, `propose-${DAY}-1-1`]);
  });

  it.each(["failed", "invalid_request"])(
    "is run once more when its run ended without an answer, as %s, and never a third time",
    async (kind) => {
      const { app, project, asked } = await none();
      const why = `The agent gave up. ${"x".repeat(600)}`;
      app.world.onPropose = () => ({ kind, why });
      const failed = { opened: [], problems: [`No proposal was made. ${why.slice(0, 494)} [cut]`] };

      expect(await propose(app, project)).toEqual(failed);
      expect(await propose(app, project)).toEqual(failed);
      expect(await propose(app, project)).toEqual(failed);
      expect(asked().map((request) => [request.run.id, request.attempt])).toEqual([
        [`propose-${DAY}-0-1`, 1],
        [`propose-${DAY}-0-2`, 2],
      ]);
    },
  );

  it("takes the answer of the second run, when the first one gave none", async () => {
    const { app, project, asked } = await none();
    app.world.onPropose = (request) =>
      request.attempt === 1
        ? { kind: "failed", why: "It broke." }
        : { proposals: [proposal("one", [PARKED])] };

    expect(await propose(app, project)).toEqual({
      opened: [],
      problems: ["No proposal was made. It broke."],
    });
    expect(await propose(app, project)).toEqual(opened("improve-one"));
    expect(asked()).toHaveLength(2);
  });

  it("waits for a runtime that could not take the work until the instant it gave, and not past it", async () => {
    const { app, project, clock, asked } = await none();
    const until = START_MS + 60_000;
    app.world.onPropose = (request) =>
      request.attempt === 1 ? { kind: "postponed", why: "Out of quota.", until } : { proposals: [] };
    const waiting = { opened: [], problems: ["No proposal was made. Out of quota."] };

    expect(await propose(app, project)).toEqual(waiting);
    clock.advance(59_999);
    expect(await propose(app, project)).toEqual(waiting);
    expect(asked()).toHaveLength(1);

    clock.advance(1);
    expect(await propose(app, project)).toEqual(NOTHING);
    expect(asked()).toHaveLength(2);
  });

  it("does not wait for a runtime that gave no instant, nor for one whose run failed", async () => {
    const { app, project, asked } = await none();
    app.world.onPropose = (request) =>
      request.attempt === 1 ? { kind: "postponed", why: "Out of quota." } : { proposals: [] };

    await propose(app, project);
    expect(await propose(app, project)).toEqual(NOTHING);
    expect(asked()).toHaveLength(2);
  });
});

describe("the process dying while boros asks work of a project", () => {
  const one = [proposal("one", [PARKED])];

  it("dies at the one call that it makes outside: the start of the run of the proposer", async () => {
    const { app, project } = await measured({}, one);
    expect(await callsIn(app, (living) => propose(living, project))).toBe(1);
  });

  it.each(everyDeath(1))(
    "at call $atCall, $moment it took effect: a new process opens the stream once, from one run of the proposer",
    async (death) => {
      const store = new MemoryStore();
      const world = new FakeWorld();
      const project = improving();
      const clock = handClock(START_MS);
      const born = (ids: string) =>
        testApplication({ store, world, project, clock, ids: sequentialIds(ids) });
      const before = born("before");
      world.onGates = () => ({ kind: "failed", gate: "tests", detail: "1 failed" });
      await plan(before, id("broken"), oneStep);
      await runUntilIdle(before);
      world.onPropose = () => ({ proposals: one });

      const dying = mortal(born("first"), death);
      await Promise.race([propose(dying.app, project), dying.died]);
      await dying.atRest();
      expect(await historyOf(before, id("improve-one"))).toEqual([]);

      const survivor = born("second");
      expect(await stopStrays(survivor)).toBe(0);
      expect(await propose(survivor, project)).toEqual(opened("improve-one"));
      expect(await propose(survivor, project)).toEqual(NOTHING);
      expect(world.requests.filter((request) => request.purpose === "propose")).toHaveLength(1);
      expect(await historyOf(survivor, id("improve-one"))).toHaveLength(1);
    },
  );

  it("leaves the run of a proposer going when a new process starts, and takes its answer when it ends", async () => {
    const { app, project, asked } = await measured({}, one);
    const answer = Promise.withResolvers<unknown>();
    app.world.onPropose = () => answer.promise;
    const dying = mortal(app, { atCall: 1, moment: "after" });
    void propose(dying.app, project);
    await until(() => asked().length === 1);

    const survivor = testApplication({ store: app.store, world: app.world, project, clock: app.clock });
    const stray = {
      kind: "gates",
      ref: { stream: id("shop"), id: EffectIdSchema.parse("an-effect-that-is-gone") },
    } as const;
    app.world.left = [stray];
    expect(await app.world.list()).toHaveLength(2);
    expect(await stopStrays(survivor)).toBe(1);
    expect(app.world.stopped).toEqual([stray]);

    answer.resolve({ proposals: one });
    await dying.atRest();
    expect(await propose(survivor, project)).toEqual(opened("improve-one"));
    expect(asked()).toHaveLength(1);
  });
});
