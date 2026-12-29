import { MS_PER_MINUTE, type Policy, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { RunRequest } from "../agent/run-contract.ts";
import { nextWake, runUntilIdle } from "../service/run.ts";
import { handClock } from "../testing/clocks.ts";
import { APPROVED } from "../testing/endings.ts";
import { type FakeEnding, TEST_POLICY, testApplication } from "../testing/fakes.ts";
import { oneStep, open, plan, statusOf, stream } from "../testing/requests.ts";
import { RecordedTroubles } from "../testing/troubles.ts";

const gone = { runtime: "fake", model: "the-gone" };
const alive = { runtime: "fake", model: "the-alive" };
const standIn = { runtime: "fake", model: "the-stand-in" };

const RETRY_MS = TEST_POLICY.quota.retryMinutes * MS_PER_MINUTE;

const ABOUT = "the model the-gone of the runtime fake";
const MISSING =
  "The model the-gone of the runtime fake does not exist, or the account may not use it, and waiting does not bring it back.";
const toldWith = (places: string) =>
  `${MISSING} Put a model that the account may use in these places of the policy file, and start boros again: ${places}.`;

const done: FakeEnding = { kind: "succeeded", summary: "done" };
const missing = (model: string) =>
  ({ kind: "postponed", why: `The model ${model} does not exist.`, model, modelMissing: true }) as const;

const policyOf = (routes: object, parts: object = {}): Policy =>
  PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1, ...parts, routes });

function applicationWithout(models: Set<string>, policy: Policy) {
  const clock = handClock();
  const troubles = new RecordedTroubles();
  const app = testApplication({ policy, clock, troubles });
  const refusedOr =
    <Answer>(answer: Answer) =>
    ({ route }: RunRequest) =>
      route.model !== undefined && models.has(route.model) ? missing(route.model) : answer;
  app.world.onRun = refusedOr(done);
  app.world.onReview = refusedOr(APPROVED);
  const asked = () => app.world.requests.map(({ purpose, route }) => `${purpose} ${route.model}`);
  return { app, clock, troubles, asked };
}

const streams = ["one", "two", "three"].map((name) => StreamIdSchema.parse(name));

describe("several streams on a model that does not exist", () => {
  it("are none of them parked, wait with no attempt spent, and go on once the model is there", async () => {
    const models = new Set([gone.model]);
    const { app, clock, asked } = applicationWithout(
      models,
      policyOf({ implement: gone, diagnose: alive, rescue: alive }),
    );
    for (const each of streams) await plan(app, each, oneStep);
    for (let holds = 0; holds < 3; holds++) {
      await runUntilIdle(app);
      expect(await nextWake(app)).toBe(clock.now() + RETRY_MS);
      for (const each of streams) {
        expect(await statusOf(app, each)).toMatchObject({ status: "ready", attempt: 1, rescued: false });
      }
      clock.advance(RETRY_MS);
    }

    models.clear();
    await runUntilIdle(app);
    for (const each of streams) expect((await statusOf(app, each)).status).toBe("merged");
    expect(new Set(asked())).toEqual(new Set(["implement the-gone"]));
  });

  it("are told of in one line, the same when the hold ended and the model refused again", async () => {
    const policy = policyOf({ implement: gone });
    const { app, clock, troubles } = applicationWithout(new Set([gone.model]), policy);
    for (const each of streams) await plan(app, each, oneStep);
    await runUntilIdle(app);
    const toldInFirstHold = troubles.ofModels.length;
    clock.advance(RETRY_MS);
    await runUntilIdle(app);

    expect(toldInFirstHold).toBeGreaterThan(0);
    expect(troubles.ofModels.length).toBeGreaterThan(toldInFirstHold);
    const line = { about: ABOUT, wrong: [toldWith("`routes.implement`")] };
    expect(troubles.ofModels).toEqual(troubles.ofModels.map(() => line));
    expect(troubles.told).toEqual([]);
  });

  it("leave the other models of the runtime taking work", async () => {
    const policy = policyOf({ implement: alive, plan: gone });
    const { app } = applicationWithout(new Set([gone.model]), policy);
    app.world.onPlan = () => missing(gone.model);
    await open(app, stream);
    await runUntilIdle(app);
    for (const each of streams) await plan(app, each, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "queued", hold: { model: gone.model } });
    for (const each of streams) expect((await statusOf(app, each)).status).toBe("merged");
  });
});

describe("a role whose model does not exist", () => {
  const reviewed = { review: { fromTier: "T0" } };

  it("finishes its work on the route that it names for while its own is held", async () => {
    const routes = { implement: { ...gone, whileHeld: standIn }, review: { ...gone, whileHeld: alive } };
    const { app, asked } = applicationWithout(new Set([gone.model]), policyOf(routes, reviewed));
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(asked()).toEqual([
      "implement the-gone",
      "implement the-stand-in",
      "review the-gone",
      "review the-alive",
    ]);
  });

  it("waits when it names none", async () => {
    const policy = policyOf({ implement: alive, review: gone }, reviewed);
    const { app, clock, asked } = applicationWithout(new Set([gone.model]), policy);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const hold = { runtime: "fake", model: gone.model, until: clock.now() + RETRY_MS };
    expect(await statusOf(app, stream)).toMatchObject({ status: "reviewing", failures: 0, hold });
    expect(asked()).toEqual(["implement the-alive", "review the-gone"]);
  });
});

describe("the trouble of a model that does not exist", () => {
  it("is over only when a run on that model was answered, and is told again when it then goes missing", async () => {
    const models = new Set([gone.model]);
    const policy = policyOf({ implement: gone, plan: alive }, { replan: { times: 0 } });
    const { app, clock, troubles } = applicationWithout(models, policy);
    const toldOfModel = () => troubles.ofModels.filter(({ about }) => about === ABOUT);
    const afterHold = async () => {
      clock.advance(RETRY_MS);
      await runUntilIdle(app);
    };
    const [first = stream, second = stream, third = stream] = streams;
    await plan(app, first, oneStep);
    await runUntilIdle(app);
    const line = { about: ABOUT, wrong: [toldWith("`routes.implement`")] };
    expect(toldOfModel()).toEqual([line]);

    app.world.onRun = () => ({ kind: "postponed", why: "Out of quota.", model: gone.model });
    await afterHold();
    app.world.onRun = () => ({ kind: "failed", why: "it does not build" });
    await afterHold();
    expect((await statusOf(app, first)).status).toBe("parked");
    expect(toldOfModel()).toEqual([line]);

    app.world.onRun = () => done;
    await plan(app, second, oneStep);
    await runUntilIdle(app);
    expect(toldOfModel()).toEqual([line, { about: ABOUT, wrong: [] }]);

    app.world.onRun = () => missing(gone.model);
    await plan(app, third, oneStep);
    await runUntilIdle(app);
    expect(toldOfModel()).toEqual([line, { about: ABOUT, wrong: [] }, line]);
  });

  it("is not over when a run on another model was answered", async () => {
    const policy = policyOf({ implement: { ...gone, whileHeld: standIn } });
    const { app, troubles } = applicationWithout(new Set([gone.model]), policy);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(troubles.ofModels).toEqual([
      { about: ABOUT, wrong: [toldWith("`routes.implement`")] },
      { about: "the model the-stand-in of the runtime fake", wrong: [] },
    ]);
  });
});
