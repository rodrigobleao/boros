import { MAX_GATE_DETAIL_CHARS, MS_PER_MINUTE, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stateOf } from "../log/history.ts";
import { ProjectConfigSchema } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_RUN,
  CALLS_OF_A_STEP,
} from "../testing/calls.ts";
import { type HandClock, handClock, sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { FakeWorld, TEST_PROJECT, type TestApplication, testApplication } from "../testing/fakes.ts";
import type { FakeGate } from "../testing/gate-rounds.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "../testing/requests.ts";

const WAIT_MS = 10 * MS_PER_MINUTE;
const COST_OF_A_RUN_MICRO_USD = 10_000;

const project = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  setup: [
    { name: "fetch", command: ["fetch-the-packages"] },
    { name: "install", command: ["install-the-packages"] },
  ],
});

const ABORTED: FakeGate = { kind: "ended_by_signal", exitCode: 134, printed: "" };
const REFUSED: FakeGate = { kind: "refused", printed: "the registry is unreachable" };
const PASSED: FakeGate = { kind: "passed" };
const FINDINGS = "src/books.ts:3 expected 2, got 3";
const PARKED_FOR_IT = {
  status: "parked",
  reason: "could_not_run",
  detail:
    "The setup command install could not run: ended by a signal, with exit code 134\nIt printed nothing.",
};

type Fault = { readonly beforeAttempt: number; readonly ended: FakeGate };

function worldWithFault({ beforeAttempt, ended }: Fault, refusesFirstAttempt = beforeAttempt > 1): FakeWorld {
  const world = new FakeWorld();
  let met = false;
  world.onGate = ({ name }, _seen, { ref }) => {
    const isBeforeARun = ref.id.endsWith("-setup");
    const runs = world.requests.length;
    if (name === "tests") {
      return refusesFirstAttempt && runs === 1 ? { kind: "refused", printed: FINDINGS } : PASSED;
    }
    if (name !== "install" || !isBeforeARun || met || runs !== beforeAttempt - 1) return PASSED;
    met = true;
    return ended;
  };
  return world;
}

async function streamThatMet(world: FakeWorld) {
  const clock = handClock();
  const app = testApplication({ clock, project, world });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return { app, clock };
}

async function typesOf(app: TestApplication): Promise<string[]> {
  return (await historyOf(app, stream)).map(({ body }) => body.type);
}

function setupsBeforeRuns({ world }: TestApplication): number {
  return world.rounds.filter(({ ref }) => ref.id.endsWith("-setup")).length;
}

async function takenUpWithTheSetupWell(app: TestApplication, clock: HandClock): Promise<void> {
  clock.advance(WAIT_MS);
  await runUntilIdle(app);
}

describe("a stream whose setup is ended by a signal before its first run", () => {
  const fault: Fault = { beforeAttempt: 1, ended: ABORTED };

  it("is parked as could_not_run at the first time, with the name of the command and how it ended, and no agent was started", async () => {
    const { app } = await streamThatMet(worldWithFault(fault));
    expect(await statusOf(app, stream)).toMatchObject({
      ...PARKED_FOR_IT,
      at: { status: "ready", step: 0, attempt: 1, spentMicroUsd: 0 },
    });
    expect(app.world.requests).toEqual([]);
    expect(setupsBeforeRuns(app)).toBe(1);
    expect(app.world.notices).toMatchObject([{ reason: "could_not_run", sessions: 0, usage: NO_USAGE }]);
  });

  it("has it in its log as an event of its own, with the step, the attempt, the command and the detail", async () => {
    const { app } = await streamThatMet(worldWithFault(fault));
    expect(await typesOf(app)).toEqual(["StreamPlanned", "RunStarted", "SetupCouldNotRun", "StreamParked"]);
    expect((await historyOf(app, stream))[2]?.body).toEqual({
      type: "SetupCouldNotRun",
      step: 0,
      attempt: 1,
      gate: "install",
      detail: "ended by a signal, with exit code 134\nIt printed nothing.",
    });
  });

  it("reaches the trunk once it is taken up with the setup well, by a first run in a clean workspace that is told what any first run is", async () => {
    const { app, clock } = await streamThatMet(worldWithFault(fault));
    await takenUpWithTheSetupWell(app, clock);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.opened).toEqual([`prepare ${stream}`, `prepare ${stream}`]);
    const { app: spared } = await streamThatMet(worldWithFault({ beforeAttempt: 1, ended: PASSED }));
    expect(app.world.requests).toHaveLength(1);
    expect(app.world.requests[0]).toMatchObject({ purpose: "implement", step: 0, attempt: 1 });
    expect(app.world.requests[0]).not.toHaveProperty("session");
    expect(app.world.requests[0]?.brief).toEqual(spared.world.requests[0]?.brief);
  });
});

describe("a stream whose setup is ended by a signal before its second attempt", () => {
  const fault: Fault = { beforeAttempt: 2, ended: ABORTED };

  it("is parked at that attempt, with what it spent and nothing granted after it", async () => {
    const { app } = await streamThatMet(worldWithFault(fault));
    const history = await historyOf(app, stream);
    expect((await typesOf(app)).slice(-4)).toEqual([
      "StepRetryGranted",
      "RunStarted",
      "SetupCouldNotRun",
      "StreamParked",
    ]);
    expect(stateOf(history.slice(0, -3))).toMatchObject({
      status: "ready",
      attempt: 2,
      spentMicroUsd: COST_OF_A_RUN_MICRO_USD,
    });
    expect(stateOf(history)).toMatchObject({
      ...PARKED_FOR_IT,
      at: { status: "ready", attempt: 2, spentMicroUsd: COST_OF_A_RUN_MICRO_USD },
    });
    expect(app.world.requests).toHaveLength(1);
  });

  it("goes on from the work in the folder once it is taken up, by a second attempt still told what refused the first", async () => {
    const { app, clock } = await streamThatMet(worldWithFault(fault));
    await takenUpWithTheSetupWell(app, clock);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.opened).toEqual([`prepare ${stream}`, `reopen ${stream}`, `reopen ${stream}`]);
    const [first, second, ...others] = app.world.requests;
    expect(others).toEqual([]);
    expect(second).toMatchObject({ attempt: 2, session: `session-of-${first?.run.id}` });
    expect(second?.brief.followUp).toContain(FINDINGS);
    const spared = await streamThatMet(worldWithFault({ beforeAttempt: 2, ended: PASSED }));
    expect(second?.brief).toEqual(spared.app.world.requests[1]?.brief);
  });
});

describe("what is said of a setup command that could not run", () => {
  const CUT_MARK = "\n[the end of the output is not shown]";

  async function detailInTheLog(detail: string) {
    const world = new FakeWorld();
    world.onGates = () => ({ kind: "could_not_run", gate: "install", detail });
    const { app } = await streamThatMet(world);
    const event = (await historyOf(app, stream)).find(({ body }) => body.type === "SetupCouldNotRun");
    return event?.body.type === "SetupCouldNotRun" ? event.body.detail : undefined;
  }

  it("is whole when it is as long as an event may hold", async () => {
    const detail = `first\n${"x".repeat(MAX_GATE_DETAIL_CHARS - 10)}last`;
    expect(detail).toHaveLength(MAX_GATE_DETAIL_CHARS);
    expect(await detailInTheLog(detail)).toBe(detail);
  });

  it("keeps its beginning when it is one character longer, and says that its end is not shown", async () => {
    const detail = `first\n${"x".repeat(MAX_GATE_DETAIL_CHARS - 9)}last`;
    const kept = `first\n${"x".repeat(MAX_GATE_DETAIL_CHARS - 6 - CUT_MARK.length)}${CUT_MARK}`;
    expect(kept).toHaveLength(MAX_GATE_DETAIL_CHARS);
    expect(await detailInTheLog(detail)).toBe(kept);
  });
});

describe("a stream whose setup prints why and ends with 1 before its run", () => {
  it("tries it again, and goes on to the trunk when it passes then", async () => {
    const { app, clock } = await streamThatMet(worldWithFault({ beforeAttempt: 1, ended: PASSED }));
    expect((await statusOf(app, stream)).status).toBe("merged");

    const world = new FakeWorld();
    let tries = 0;
    world.onGates = () =>
      tries++ === 0 ? { kind: "failed", gate: "install", detail: "no registry" } : { kind: "passed" };
    const refusedOnce = testApplication({ clock, project, world });
    await plan(refusedOnce, stream, oneStep);
    await runPastPauses(refusedOnce, clock);
    expect((await statusOf(refusedOnce, stream)).status).toBe("merged");
    expect(await typesOf(refusedOnce)).toEqual(await typesOf(app));
  });

  it("is parked for the effect that kept failing, and not as could_not_run", async () => {
    const clock = handClock();
    const app = testApplication({ clock, project });
    app.world.onGate = ({ name }) => (name === "install" ? REFUSED : PASSED);
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect(setupsBeforeRuns(app)).toBe(3);
    expect(await typesOf(app)).toEqual(["StreamPlanned", "RunStarted", "StreamParked"]);
  });
});

describe("a stream that was told to stop while its setup ran", () => {
  it("ends as cancelled when that setup could not run, with no session counted", async () => {
    const world = worldWithFault({ beforeAttempt: 1, ended: ABORTED });
    const app = testApplication({ project, world });
    const runRound = world.runRound.bind(world);
    world.runRound = async (request) => {
      const outcome = await runRound(request);
      await tell(app, stream, { type: "CancelStream", why: "No longer wanted." });
      return outcome;
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "cancelled",
      detail: "No longer wanted.",
    });
    expect(await typesOf(app)).toEqual(["StreamPlanned", "RunStarted", "StreamStopping", "StreamParked"]);
    expect(world.requests).toEqual([]);
    expect(world.notices).toMatchObject([{ reason: "cancelled", sessions: 0 }]);
  });
});

const SETUP_RUN = 1;
const CALLS_UP_TO_THE_PARK = 1 + SETUP_RUN + 1;
const CALLS_OF_THE_ATTEMPT_AND_THE_TRUNK = SETUP_RUN + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;
const CALLS_OF_A_REFUSED_ATTEMPT = SETUP_RUN + CALLS_OF_A_RUN + 2 * CALLS_OF_A_LOCAL_ROUND;

describe.each([
  { beforeAttempt: 1, calls: CALLS_UP_TO_THE_PARK + CALLS_OF_THE_ATTEMPT_AND_THE_TRUNK },
  {
    beforeAttempt: 2,
    calls: CALLS_OF_A_REFUSED_ATTEMPT + CALLS_UP_TO_THE_PARK + CALLS_OF_THE_ATTEMPT_AND_THE_TRUNK,
  },
])(
  "the process dying while the setup before attempt $beforeAttempt could not run",
  ({ beforeAttempt, calls }) => {
    async function workUntilParkedAndTakenUp(app: TestApplication, clock: HandClock): Promise<void> {
      await plan(app, stream, oneStep);
      await runUntilIdle(app);
      await takenUpWithTheSetupWell(app, clock);
    }

    it("dies at every call that the work makes: none is left out", async () => {
      const clock = handClock();
      const app = testApplication({
        clock,
        project,
        world: worldWithFault({ beforeAttempt, ended: ABORTED }),
      });
      expect(await callsIn(app, (counted) => workUntilParkedAndTakenUp(counted, clock))).toBe(calls);
      expect((await statusOf(app, stream)).status).toBe("merged");
    });

    it.each(everyDeath(calls))(
      "at call $atCall, $moment it took effect: a new process ends where one that lived does, with one event and one park",
      async (death) => {
        const store = new MemoryStore();
        const clock = handClock();
        const world = worldWithFault({ beforeAttempt, ended: ABORTED });
        const first = testApplication({ store, world, clock, project, ids: sequentialIds("first") });
        const dying = mortal(first, death);
        await Promise.race([workUntilParkedAndTakenUp(dying.app, clock), dying.died]);
        await dying.atRest();

        const survivor = testApplication({ store, world, clock, project, ids: sequentialIds("second") });
        await runUntilIdle(survivor);
        const types = await typesOf(survivor);
        expect(types.filter((type) => type === "SetupCouldNotRun")).toHaveLength(1);
        expect(types.filter((type) => type === "StreamParked")).toHaveLength(1);

        await takenUpWithTheSetupWell(survivor, clock);
        expect((await statusOf(survivor, stream)).status).toBe("merged");
        expect(world.requests.map(({ attempt }) => attempt)).toEqual(beforeAttempt === 1 ? [1] : [1, 2]);
        const lived = await streamThatMet(worldWithFault({ beforeAttempt, ended: ABORTED }));
        await takenUpWithTheSetupWell(lived.app, lived.clock);
        expect(await typesOf(survivor)).toEqual(await typesOf(lived.app));
      },
    );
  },
);
