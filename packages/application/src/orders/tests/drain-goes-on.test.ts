import {
  InstantSchema,
  MS_PER_MINUTE,
  NO_USAGE,
  PolicySchema,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { handleCommand } from "../../log/handle-command.ts";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { failToReachRemote } from "../../testing/beside-lasting-run.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { type HandClock, handClock } from "../../testing/clocks.ts";
import { answerPlanning, carryingAtMost, firstPart, secondPart } from "../../testing/divided.ts";
import { DONE } from "../../testing/endings.ts";
import { ChecksAnsweredByHand, kindsInLogOf } from "../../testing/entry-line.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { drainNaming, drainOn, liftDrainOn, newOrder, ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import {
  fromOwner,
  historyOf,
  oneStep,
  open,
  plan,
  statusOf,
  stream,
  twoSteps,
  until,
} from "../../testing/requests.ts";
import { historyOfBodies, planned } from "../../testing/stored.ts";

const [second, held] = [StreamIdSchema.parse("stream-2"), StreamIdSchema.parse("held-back")];
const HOLD_MS = 5 * MS_PER_MINUTE;
const REVISIT_MS = 10 * MS_PER_MINUTE;

function planOneAndDrain(app: TestApplication): Promise<void> {
  const planHeld = { type: "PlanStream", intent: "Sell books", plan: oneStep } as const;
  return app.store.transaction(async (tx) => {
    await handleCommand(app, tx, fromOwner("plan-held-back"), held, planHeld);
    await tx.recordOrderToHoldBack(newOrder(ON_SHOP, "drain-of-shop", drainNaming()));
  });
}

function drainOnce(app: TestApplication): () => Promise<void> {
  let given: Promise<void> | undefined;
  return () => {
    given ??= planOneAndDrain(app);
    return given;
  };
}

type Reached = {
  readonly app: TestApplication;
  readonly work: () => Promise<unknown>;
  readonly ends?: readonly StreamId[];
};

function reachRunOfFirstStep(): Reached {
  const app = testApplication({});
  const drain = drainOnce(app);
  app.world.onRun = async () => {
    await drain();
    return DONE;
  };
  return {
    app,
    work: async () => {
      await plan(app, stream, twoSteps);
      await runUntilIdle(app);
    },
  };
}

function reachWaitForRemote(): Reached {
  const checks = new ChecksAnsweredByHand();
  const app = testApplication({ project: PROJECT_CHECKED_ONCE_WHOLE, checks });
  return {
    app,
    work: async () => {
      await plan(app, stream, oneStep);
      const working = runUntilIdle(app);
      await checks.untilAsked(1);
      await planOneAndDrain(app);
      checks.passAllFromNowOn();
      await working;
    },
  };
}

function reachRuntimeOnHold(): Reached {
  const clock = handClock();
  const app = testApplication({ clock });
  const until = InstantSchema.parse(clock.now() + HOLD_MS);
  app.world.onRun = () => (clock.now() < until ? { kind: "postponed", why: "out of quota", until } : DONE);
  return {
    app,
    work: async () => {
      await plan(app, stream, oneStep);
      await runUntilIdle(app);
      await planOneAndDrain(app);
      await runUntilIdle(app);
      expect(await statusOf(app, stream)).toMatchObject({ status: "ready", hold: { until } });
      expect(await nextWake(app)).toBe(until);
      clock.advance(HOLD_MS);
      expect(await nextWake(app)).toBe(until);
      await runUntilIdle(app);
    },
  };
}

function reachTurnIntoTrunk(): Reached {
  const app = testApplication({});
  const drain = drainOnce(app);
  const integrate = app.world.integrate.bind(app.world);
  app.world.integrate = async (project, id, verified) => {
    if (id === stream) {
      await until(async () => (await statusOf(app, second)).status === "integrating");
      await drain();
    }
    return integrate(project, id, verified);
  };
  return {
    app,
    ends: [stream, second],
    work: async () => {
      await plan(app, stream, oneStep);
      await plan(app, second, oneStep);
      await runUntilIdle(app);
    },
  };
}

function reachRefusalOfGates(): Reached {
  const app = testApplication({
    policy: PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 0 } }),
  });
  const drain = drainOnce(app);
  let rounds = 0;
  app.world.onGates = async () => {
    await drain();
    rounds += 1;
    return rounds === 1 ? { kind: "failed", gate: "tests", detail: "one failed" } : { kind: "passed" };
  };
  return {
    app,
    work: async () => {
      await plan(app, stream, oneStep);
      await runUntilIdle(app);
      expect(await kindsInLogOf(app, stream)).toContain("StepRetryGranted");
    },
  };
}

function reachRefusalOfReview(): Reached {
  const routes = { ...TEST_POLICY.routes, review: { runtime: "other-family" } };
  const app = testApplication({ policy: PolicySchema.parse({ ...TEST_POLICY, routes }) });
  app.world.onChange = () => ({ paths: ["package.json"], lines: 12 });
  const finding = { path: "package.json", problem: "It is wrong.", evidence: "The test fails." };
  let reviews = 0;
  app.world.onReview = () =>
    reviews++ === 0 ? { verdict: "reject", findings: [finding] } : { verdict: "approve", findings: [] };
  const drain = drainOnce(app);
  const start = app.world.start.bind(app.world);
  app.world.start = async (request) => {
    if (request.purpose === "review") await drain();
    return start(request);
  };
  return {
    app,
    work: async () => {
      await plan(app, stream, oneStep);
      await runUntilIdle(app);
      expect(await kindsInLogOf(app, stream)).toEqual(
        expect.arrayContaining(["ReviewRejected", "ReviewPassed"]),
      );
    },
  };
}

function reachWaitForRevisit(): Reached {
  const clock: HandClock = handClock();
  const app = testApplication({ clock });
  app.world.onIntegrate = failToReachRemote;
  return {
    app,
    work: async () => {
      await plan(app, stream, oneStep);
      await runPastPauses(app, clock);
      expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
      app.world.onIntegrate = () => undefined;
      await planOneAndDrain(app);
      expect(await nextWake(app)).toBe(clock.now() + REVISIT_MS);
      clock.advance(REVISIT_MS);
      await runUntilIdle(app);
    },
  };
}

function reachPlanning(): Reached {
  const app = testApplication({});
  const drain = drainOnce(app);
  const start = app.world.start.bind(app.world);
  app.world.start = async (request) => {
    await drain();
    return start(request);
  };
  return {
    app,
    work: async () => {
      await open(app, stream);
      await runUntilIdle(app);
    },
  };
}

describe("a stream that had started when a drain is given", () => {
  it.each([
    { was: "between two steps", reach: reachRunOfFirstStep },
    { was: "being planned", reach: reachPlanning },
    { was: "waiting for its remote", reach: reachWaitForRemote },
    { was: "waiting for a runtime on hold", reach: reachRuntimeOnHold },
    { was: "waiting for its turn into the trunk", reach: reachTurnIntoTrunk },
    { was: "about to be mended after its gates", reach: reachRefusalOfGates },
    { was: "in its review, which sends it back", reach: reachRefusalOfReview },
    { was: "stopped, to be taken up again", reach: reachWaitForRevisit },
  ])("enters the trunk, and one that had not stays as it was: $was", async ({ reach }) => {
    const { app, work, ends = [stream] } = reach();
    await work();
    for (const id of ends) expect((await statusOf(app, id)).status).toBe("merged");
    expect(await kindsInLogOf(app, held)).toEqual(["StreamPlanned"]);
    expect(await nextWake(app)).toBeUndefined();

    await liftDrainOn(app, ON_SHOP);
    expect(await kindsInLogOf(app, held)).toEqual(["StreamPlanned"]);
    await runUntilIdle(app);
    expect((await statusOf(app, held)).status).toBe("merged");
  });

  it("is over once its plan divides it, and its parts, which had not started, wait", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    answerPlanning(app, twoSteps);
    const shop = StreamIdSchema.parse("shop");
    const start = app.world.start.bind(app.world);
    const drain = drainOnce(app);
    app.world.start = async (request) => {
      await drain();
      return start(request);
    };
    await open(app, shop);
    await runUntilIdle(app);
    expect((await statusOf(app, shop)).status).toBe("divided");
    for (const part of [firstPart, secondPart])
      expect(await kindsInLogOf(app, part)).toEqual(["StreamPlanned"]);

    await liftDrainOn(app, ON_SHOP);
    await runUntilIdle(app);
    for (const part of [firstPart, secondPart]) expect((await statusOf(app, part)).status).toBe("merged");
  });
});

describe("a log written before there were orders", () => {
  const route = { runtime: "fake" };
  const until = 5;
  it.each([
    {
      started: "by its planning",
      bodies: [{ type: "StreamOpened", intent: "Sell books" }, { type: "PlanningStarted", route }, planned()],
    },
    {
      started: "by a run",
      bodies: [
        planned(),
        { type: "RunStarted", step: 0, attempt: 1, route },
        {
          type: "RunPostponed",
          step: 0,
          attempt: 1,
          usage: NO_USAGE,
          runtime: "fake",
          until,
          why: "out of quota",
        },
      ],
    },
  ])("says which streams had started, and those go on: $started", async ({ bodies }) => {
    const app = testApplication({});
    const older = historyOfBodies(
      "stream-1",
      bodies.map((body, index) => [index + 1, body] as const),
    );
    const notStarted = historyOfBodies("held-back", [[4, planned()]]);
    await app.store.transaction((tx) => tx.append([...older, ...notStarted]));
    await drainOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(await historyOf(app, held)).toEqual(notStarted);
  });
});
