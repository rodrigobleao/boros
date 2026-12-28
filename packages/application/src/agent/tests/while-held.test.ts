import { InstantSchema, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { handClock, sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { APPROVED, DIAGNOSED } from "../../testing/endings.ts";
import { type FakeEnding, FakeWorld, TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import type { RunRequest } from "../run-contract.ts";

const writer = { runtime: "fake", model: "the-writer" };
const reader = { runtime: "fake", model: "the-reader" };
const diagnoser = { runtime: "fake", model: "the-diagnoser" };
const standIn = { runtime: "fake", model: "the-stand-in" };

/**
 * One attempt a step, every change read, a diagnosis before the rescue, and a route to use while
 * the reader or the diagnoser is held.
 */
const POLICY = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 1,
  gates: { rerunsOnFailure: 0 },
  review: { fromTier: "T0" },
  routes: {
    implement: writer,
    rescue: writer,
    review: { ...reader, whileHeld: standIn },
    diagnose: { ...diagnoser, whileHeld: standIn },
  },
});

const done: FakeEnding = { kind: "succeeded", summary: "done" };
const gaveUp: FakeEnding = { kind: "failed", why: "it does not build" };

/** Later than any instant a test reaches: the model that refused is held for the whole test. */
const RESETS_AT = InstantSchema.parse(handClock().now() + 30 * MS_PER_MINUTE);

/** What Claude Code says when the limit of one model is reached, as the adapter reads it. */
const refusedFor = (model: string) =>
  ({ kind: "postponed", why: "You've hit your limit", until: RESETS_AT, model }) as const;

/** The first run of the step gives up, and the rescue does it. The reader and the diagnoser are held. */
function heldWorld(world = new FakeWorld()): FakeWorld {
  world.onRun = (request) => (request.attempt === 1 ? gaveUp : done);
  world.onReview = (request) => (request.route.model === reader.model ? refusedFor(reader.model) : APPROVED);
  world.onDiagnose = (request) =>
    request.route.model === diagnoser.model ? refusedFor(diagnoser.model) : DIAGNOSED;
  return world;
}

const asked = (world: FakeWorld, purpose: RunRequest["purpose"]) =>
  world.requests.filter((request) => request.purpose === purpose).map((request) => request.route.model);

/**
 * Every call to the outside world of the step: the run that gives up, the diagnosis, the rescue,
 * its gates and commit, the review and the trunk, with one more ask of each model that is held.
 */
const CALLS = 21;

describe("a review and a diagnosis whose model is held, and whose role names a route to use meanwhile", () => {
  it("go to that route without waiting, and the stream reaches the trunk before the model takes work again", async () => {
    const app = testApplication({ policy: POLICY, clock: handClock(), world: heldWorld() });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(asked(app.world, "diagnose")).toEqual([diagnoser.model, standIn.model]);
    expect(asked(app.world, "review")).toEqual([reader.model, standIn.model]);
    const moved = (await historyOf(app, stream)).map(({ body }) => body).filter((body) => "movesTo" in body);
    expect(moved).toMatchObject([
      {
        type: "DiagnosisPostponed",
        model: diagnoser.model,
        movesTo: { route: standIn, standsInFor: diagnoser },
      },
      { type: "ReviewPostponed", model: reader.model, movesTo: { route: standIn, standsInFor: reader } },
    ]);
  });

  it("dies at every call that the work makes: none is left out", async () => {
    const world = heldWorld();
    const counted = await callsIn(
      testApplication({ world, policy: POLICY, clock: handClock() }),
      async (app) => {
        await plan(app, stream, oneStep);
        await runUntilIdle(app);
      },
    );
    expect(counted).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: a new process finishes the stream, and asks each route once",
    async (death) => {
      const store = new MemoryStore();
      const world = heldWorld();
      const clock = handClock();
      const parts = { store, world, policy: POLICY, clock };
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await plan(dying.app, stream, oneStep);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      const neverReadWithoutChecks = { kind: "asked", reading: 1 };
      expect(await statusOf(survivor, stream)).toEqual({
        status: "merged",
        commit: world.trunk,
        trunk: neverReadWithoutChecks,
      });
      expect(asked(world, "diagnose")).toEqual([diagnoser.model, standIn.model]);
      expect(asked(world, "review")).toEqual([reader.model, standIn.model]);
    },
  );
});

describe("a step whose model is held, and whose route names one to use meanwhile", () => {
  /** Nothing is read and nothing climbs: the step is run by the writer, or by the route that stands in for it. */
  const policy = PolicySchema.parse({
    ...TEST_POLICY,
    routes: { implement: { ...writer, whileHeld: standIn } },
  });

  it("starts on that route once the scheduler sees the hold, and the event says whom it stands in for", async () => {
    const world = new FakeWorld();
    world.onRun = (request) => (request.route.model === writer.model ? refusedFor(writer.model) : done);
    const app = testApplication({ policy, clock: handClock(), world });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(asked(app.world, "implement")).toEqual([writer.model, standIn.model]);
    const started = (await historyOf(app, stream))
      .map(({ body }) => body)
      .filter((body) => body.type === "RunStarted");
    expect(started).toStrictEqual([
      { type: "RunStarted", step: 0, attempt: 1, route: writer },
      { type: "RunStarted", step: 0, attempt: 1, route: standIn, standsInFor: writer },
    ]);
    // The commit of the step says who did the work, and that it was not the route of the role.
    expect(app.world.madeBy).toEqual(["fake/the-stand-in, in place of fake/the-writer, which was held"]);
  });
});
