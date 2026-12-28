import { InstantSchema, MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import { handClock } from "../testing/clocks.ts";
import { type FakeEnding, TEST_POLICY, testApplication } from "../testing/fakes.ts";
import { oneStep, open, plan, statusOf, stream } from "../testing/requests.ts";

const writer = { runtime: "fake", model: "the-writer" };
const planner = { runtime: "fake", model: "the-planner" };
const reader = { runtime: "fake", model: "the-reader" };
const diagnoser = { runtime: "fake", model: "the-diagnoser" };

/** Every role on its own model of the same runtime, every change read, and one attempt before the diagnosis. */
const ONE_RUNTIME = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 1,
  gates: { rerunsOnFailure: 0 },
  review: { fromTier: "T0" },
  routes: { implement: writer, plan: planner, review: reader, diagnose: diagnoser, rescue: writer },
});

const done: FakeEnding = { kind: "succeeded", summary: "done" };

function heldApplication() {
  const clock = handClock();
  const app = testApplication({ policy: ONE_RUNTIME, clock });
  app.world.remembers = false;
  const resetsAt = InstantSchema.parse(clock.now() + 30 * MS_PER_MINUTE);
  const refusedFor = (model: string) =>
    ({ kind: "postponed", why: "You've hit your limit", until: resetsAt, model }) as const;
  return { app, resetsAt, refusedFor };
}

describe("work that a runtime refused for the limit of one model", () => {
  it("holds that model alone when it is the model of the run", async () => {
    const { app, resetsAt, refusedFor } = heldApplication();
    app.world.onRun = () => refusedFor("the-writer");
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const hold = { runtime: "fake", model: "the-writer", until: resetsAt };
    expect(await statusOf(app, stream)).toMatchObject({ status: "ready", hold });
  });

  it("holds the whole runtime when the model it names is not the one that was asked", async () => {
    const { app, refusedFor } = heldApplication();
    app.world.onRun = () => refusedFor("the-reader");
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const waiting = await statusOf(app, stream);
    expect(waiting.status).toBe("ready");
    expect("hold" in waiting ? waiting.hold : undefined).not.toHaveProperty("model");
  });

  it("holds the model of a planning, of a review and of a diagnosis", async () => {
    const { app, resetsAt, refusedFor } = heldApplication();
    app.world.onPlan = () => refusedFor("the-planner");
    await open(app, stream);
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "queued", hold: { model: "the-planner" } });

    const reviewed = StreamIdSchema.parse("reviewed");
    app.world.onReview = () => refusedFor("the-reader");
    await plan(app, reviewed, oneStep);
    await runUntilIdle(app);
    const read = { model: "the-reader", until: resetsAt };
    expect(await statusOf(app, reviewed)).toMatchObject({ status: "reviewing", hold: read });

    const diagnosed = StreamIdSchema.parse("diagnosed");
    app.world.onRun = () => ({ kind: "failed", why: "it does not build" });
    app.world.onDiagnose = () => refusedFor("the-diagnoser");
    await plan(app, diagnosed, oneStep);
    await runUntilIdle(app);
    const asked = { model: "the-diagnoser", until: resetsAt };
    expect(await statusOf(app, diagnosed)).toMatchObject({ status: "diagnosing", hold: asked });
  });

  it("leaves the other models of the runtime taking work", async () => {
    const { app, refusedFor } = heldApplication();
    app.world.onPlan = () => refusedFor("the-planner");
    await open(app, stream);
    await runUntilIdle(app);

    const written = StreamIdSchema.parse("written");
    app.world.onRun = () => done;
    await plan(app, written, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("queued");
    expect((await statusOf(app, written)).status).toBe("merged");
  });
});
