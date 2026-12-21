import {
  ActorSchema,
  CommandIdSchema,
  type CommandMeta,
  InstantSchema,
  isInFlight,
  type Plan,
  PlanSchema,
  PolicySchema,
  ProjectIdSchema,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { handleCommand } from "./handle-command.ts";
import { stateOf } from "./history.ts";
import { runUntilIdle } from "./run.ts";
import { type Death, mortal } from "./testing/deaths.ts";
import {
  FakeWorld,
  sequentialIds,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";

const stream = StreamIdSchema.parse("stream-1");
const twoSteps = PlanSchema.parse([
  { title: "Add the model", instructions: "Create the book model." },
  { title: "Add the endpoint", instructions: "Expose the books." },
]);

function fromOwner(commandId: string, project = TEST_PROJECT.id): CommandMeta {
  return {
    id: CommandIdSchema.parse(commandId),
    organization: TEST_PROJECT.organization,
    project,
    actor: ActorSchema.parse({ kind: "person", id: "ana" }),
    issuedAt: InstantSchema.parse(1),
  };
}

function plan(app: TestApplication, id: StreamId, steps: Plan, commandId = `plan-${id}`) {
  return app.store.transaction((tx) =>
    handleCommand(app, tx, fromOwner(commandId), id, {
      type: "PlanStream",
      intent: "Sell books",
      plan: steps,
    }),
  );
}

const historyOf = (app: TestApplication, id: StreamId) => app.store.transaction((tx) => tx.eventsOf(id));
const statusOf = (app: TestApplication, id: StreamId) => stateOf(historyOf(app, id));

describe("a planned stream", () => {
  it("runs each step, passes the gates, commits and enters the trunk", async () => {
    const app = testApplication({});
    plan(app, stream, twoSteps);
    await runUntilIdle(app);

    expect(app.world.log).toEqual([
      "run stream-1 step 0 attempt 1",
      "gates stream-1",
      "commit stream-1 step 0",
      "run stream-1 step 1 attempt 1",
      "gates stream-1",
      "commit stream-1 step 1",
      "merge stream-1",
    ]);
    expect(statusOf(app, stream)).toEqual({ status: "merged", commit: app.world.trunk });
  });

  it("numbers its events with no gap, all in the project that asked, and names who did what", async () => {
    const app = testApplication({});
    plan(app, stream, twoSteps);
    await runUntilIdle(app);

    const history = historyOf(app, stream);
    expect(history.map((event) => event.meta.sequence)).toEqual(history.map((_, index) => index + 1));
    expect(new Set(history.map((event) => event.meta.project))).toEqual(new Set([TEST_PROJECT.id]));
    expect(history[0]?.meta.actor).toEqual({ kind: "person", id: "ana" });
    expect(history[1]?.meta.actor).toEqual({ kind: "system" });
  });

  it("gives a failed step another attempt", async () => {
    const app = testApplication({});
    app.world.onRun = ({ attempt }) =>
      attempt === 1 ? { kind: "failed", why: "the agent gave up" } : { kind: "succeeded", summary: "done" };
    plan(app, stream, PlanSchema.parse([twoSteps[0]]));
    await runUntilIdle(app);

    expect(app.world.log).toContain("run stream-1 step 0 attempt 2");
    expect(statusOf(app, stream).status).toBe("merged");
  });

  it("is parked, with the trunk untouched, when a step keeps failing its gates", async () => {
    const app = testApplication({});
    const trunkBefore = app.world.trunk;
    app.world.onGates = () => ({ kind: "failed", gate: "tests" });
    plan(app, stream, twoSteps);
    await runUntilIdle(app);

    expect(statusOf(app, stream)).toEqual({
      status: "parked",
      reason: "attempts_exhausted",
      detail: "The gate tests failed.",
    });
    expect(app.world.trunk).toBe(trunkBefore);
  });
});

describe("a command", () => {
  it("does nothing the second time it arrives with the same id", () => {
    const app = testApplication({});
    expect(plan(app, stream, twoSteps, "command-1").kind).toBe("accepted");
    expect(plan(app, stream, twoSteps, "command-1").kind).toBe("duplicate");
    expect(historyOf(app, stream)).toHaveLength(1);
  });

  it("is refused when the stream belongs to another project", () => {
    const app = testApplication({});
    plan(app, stream, twoSteps);
    const intruder = fromOwner("command-2", ProjectIdSchema.parse("another-project"));
    const result = app.store.transaction((tx) =>
      handleCommand(app, tx, intruder, stream, { type: "StartStep" }),
    );

    expect(result.kind).toBe("refused");
    expect(statusOf(app, stream).status).toBe("ready");
  });

  it("is recorded even when the rules of the stream reject it", () => {
    const app = testApplication({});
    const result = app.store.transaction((tx) =>
      handleCommand(app, tx, fromOwner("command-1"), stream, { type: "StartStep" }),
    );
    expect(result).toEqual({
      kind: "rejected",
      rejection: { reason: "unexpected_command", status: "absent" },
    });
    expect(app.store.transaction((tx) => tx.hasCommand(CommandIdSchema.parse("command-1")))).toBe(true);
  });
});

describe("an adapter that fails", () => {
  it("is tried again, and the stream goes on when it works", async () => {
    const app = testApplication({});
    const seal = app.world.seal.bind(app.world);
    let failures = 0;
    app.world.seal = async (project, id, label) => {
      if (failures++ === 0) throw new Error("the disk is busy");
      return seal(project, id, label);
    };
    plan(app, stream, twoSteps);
    await runUntilIdle(app);

    expect(statusOf(app, stream).status).toBe("merged");
  });

  it("parks the stream after failing three times in a row", async () => {
    const app = testApplication({});
    let calls = 0;
    app.world.seal = async () => {
      calls += 1;
      throw new Error("the disk is full");
    };
    plan(app, stream, twoSteps);
    await runUntilIdle(app);

    expect(calls).toBe(3);
    expect(statusOf(app, stream)).toEqual({
      status: "parked",
      reason: "effect_failed",
      detail: "the disk is full",
    });
  });
});

describe("the application, with several streams", () => {
  it("never has more of them in flight than the policy allows", async () => {
    const policy = PolicySchema.parse({ maxConcurrentStreams: 1 });
    const app = testApplication({ policy });
    const ids = ["stream-1", "stream-2", "stream-3"].map((id) => StreamIdSchema.parse(id));
    let mostInFlight = 0;
    app.world.onRun = () => {
      const inFlight = ids.filter((id) => isInFlight(statusOf(app, id))).length;
      mostInFlight = Math.max(mostInFlight, inFlight);
      return { kind: "succeeded", summary: "done" };
    };
    for (const id of ids) plan(app, id, twoSteps);
    await runUntilIdle(app);

    expect(mostInFlight).toBe(1);
    expect(ids.map((id) => statusOf(app, id).status)).toEqual(["merged", "merged", "merged"]);
  });
});

/** Every call to the outside world in a run of `twoSteps`: three per step, and the merge. */
const CALLS_IN_A_FULL_RUN = 7;
const everyDeath: Death[] = Array.from({ length: CALLS_IN_A_FULL_RUN }, (_, index) => index + 1).flatMap(
  (atCall) => [
    { atCall, moment: "before" as const },
    { atCall, moment: "after" as const },
  ],
);

describe("the process dying at any call to the outside world", () => {
  it.each(everyDeath)(
    "at call $atCall, $moment it took effect: a new process finishes the stream once",
    async (death) => {
      const store = new MemoryStore();
      const world = new FakeWorld();
      const dying = mortal(world, death);
      const doomed = testApplication({ store, world, ports: dying.ports, ids: sequentialIds("first") });
      plan(doomed, stream, twoSteps);
      await Promise.race([runUntilIdle(doomed), dying.died]);

      const survivor = testApplication({ store, world, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      const sealed = historyOf(survivor, stream).filter((event) => event.body.type === "StepSealed");
      expect(statusOf(survivor, stream)).toEqual({ status: "merged", commit: world.trunk });
      expect(sealed).toHaveLength(twoSteps.length);
      expect(world.log.filter((line) => line.startsWith("commit"))).toHaveLength(twoSteps.length);
      expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
    },
  );
});
